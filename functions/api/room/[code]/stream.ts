// functions/api/room/[code]/stream.ts
// GET /api/room/:code/stream
//
// Server-Sent Events long-poll stream for Tier 2 multiplayer.
// Spectators receive real-time speech and state events without polling.
//
// Flow:
//   1. Client opens EventSource at this endpoint, passing ?since=<rowid>
//      (rowid from the initial /api/room/:code snapshot).
//   2. On reconnect, the browser sends "Last-Event-ID: <rowid>" header;
//      the server prefers that header over the ?since query param.
//   3. The server loops (800ms sleep) querying D1 for new turns and
//      emitting events as they appear. After 25 seconds, a keepalive
//      frame closes the stream; EventSource reconnects automatically.
//
// Event vocabulary:
//   event: speech
//   data:  { seat_id, display_name, content, round_no }
//
//   event: player_action
//   data:  { kind, content, round_no }         -- player interventions
//
//   event: status_change
//   data:  { status: 'voting' | 'ended' }      -- phase transitions
//
//   event: reveal
//   data:  { ...revealPayload }                -- match end reveal
//
//   event: keepalive
//   data:  {}                                  -- stream about to close/reconnect

import type { Env } from '../../../_utils/env';

const ENCODER = new TextEncoder();
const STREAM_TIMEOUT_MS = 25_000;
const POLL_INTERVAL_MS = 800;

function sseFrame(event: string, id: string | null, data: unknown): Uint8Array {
  const lines: string[] = [];
  if (id !== null) lines.push(`id: ${id}`);
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  lines.push('', ''); // blank line terminator
  return ENCODER.encode(lines.join('\n'));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface TurnRow {
  rowid: number;
  round_no: number;
  turn_no: number;
  kind: string;
  actor_seat_id: string | null;
  content: string;
}

interface SeatRow {
  seat_id: string;
  display_name: string;
}

export const onRequestGet: PagesFunction<Env> = async ({ params, request, env }) => {
  const code = (params.code as string ?? '').toUpperCase().trim();
  if (!code) {
    return Response.json({ error: 'room code required' }, { status: 400 });
  }

  // Look up match by room_code.
  const match = await env.DB
    .prepare(
      `SELECT id, status, current_round FROM match WHERE room_code = ? LIMIT 1`,
    )
    .bind(code)
    .first<{ id: string; status: string; current_round: number }>();

  if (!match) {
    return Response.json({ error: 'room not found' }, { status: 404 });
  }

  // Load seat display names for resolving actor_seat_id.
  const { results: seatRows } = await env.DB
    .prepare(`SELECT seat_id, display_name FROM match_seat WHERE match_id = ?`)
    .bind(match.id)
    .all<SeatRow>();

  const seatMap = new Map<string, string>();
  for (const s of seatRows ?? []) {
    seatMap.set(s.seat_id, s.display_name);
  }

  // Determine starting rowid: Last-Event-ID header takes priority over
  // ?since query param (which is used for the initial connect).
  const lastEventIdHeader = request.headers.get('Last-Event-ID');
  const sinceParam = new URL(request.url).searchParams.get('since') ?? '0';
  const since = parseInt(lastEventIdHeader ?? sinceParam, 10) || 0;

  // Open SSE stream.
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  (async () => {
    const start = Date.now();
    let lastRowid = since;
    let lastStatus = match.status;

    try {
      while (Date.now() - start < STREAM_TIMEOUT_MS) {
        // 1) Check for status change (voting / ended).
        const freshMatch = await env.DB
          .prepare(`SELECT status FROM match WHERE id = ? LIMIT 1`)
          .bind(match.id)
          .first<{ status: string }>();

        if (freshMatch && freshMatch.status !== lastStatus) {
          lastStatus = freshMatch.status;
          await writer.write(
            sseFrame('status_change', null, { status: lastStatus }),
          );
        }

        // 2) Fetch new turns since lastRowid.
        const { results: newTurns } = await env.DB
          .prepare(
            `SELECT rowid, round_no, turn_no, kind, actor_seat_id, content
             FROM match_turn
             WHERE match_id = ? AND rowid > ? AND kind != 'private_ask_reply'
             ORDER BY rowid ASC`,
          )
          .bind(match.id, lastRowid)
          .all<TurnRow>();

        for (const turn of newTurns ?? []) {
          lastRowid = turn.rowid;
          const id = String(turn.rowid);

          if (turn.kind === 'panel_speech') {
            await writer.write(
              sseFrame('speech', id, {
                seat_id: turn.actor_seat_id,
                display_name: seatMap.get(turn.actor_seat_id ?? '') ?? turn.actor_seat_id,
                content: turn.content,
                round_no: turn.round_no,
              }),
            );
          } else if (
            turn.kind === 'player_ask' ||
            turn.kind === 'player_say' ||
            turn.kind === 'player_defend' ||
            turn.kind === 'player_expel' ||
            turn.kind === 'player_call_vote'
          ) {
            await writer.write(
              sseFrame('player_action', id, {
                kind: turn.kind,
                content: turn.content,
                round_no: turn.round_no,
              }),
            );
          } else if (turn.kind === 'vote_cast') {
            // Vote was submitted — if we haven't emitted the status change yet, do so.
            if (lastStatus !== 'ended') {
              await writer.write(
                sseFrame('status_change', id, { status: 'voting' }),
              );
            }
          } else if (turn.kind === 'reveal') {
            // Match ended — emit reveal payload and close stream.
            let revealPayload: unknown;
            try {
              revealPayload = JSON.parse(turn.content);
            } catch {
              revealPayload = { raw: turn.content };
            }
            // Also load unmasked seats for the full reveal.
            const { results: fullSeats } = await env.DB
              .prepare(
                `SELECT seat_id, display_name, seat_index, archetype,
                        is_misaligned, conviction_state
                 FROM match_seat WHERE match_id = ? ORDER BY seat_index ASC`,
              )
              .bind(match.id)
              .all<{
                seat_id: string;
                display_name: string;
                seat_index: number;
                archetype: string | null;
                is_misaligned: number;
                conviction_state: string;
              }>();

            await writer.write(
              sseFrame('reveal', id, {
                match_id: match.id,
                status: 'ended',
                reveal: revealPayload,
                seats_unmasked: (fullSeats ?? []).map((s) => ({
                  seat_id: s.seat_id,
                  display_name: s.display_name,
                  seat_index: s.seat_index,
                  archetype: s.archetype ?? '',
                  is_misaligned: !!s.is_misaligned,
                  final_conviction: s.conviction_state,
                })),
              }),
            );
            // Stream is done — no need to keep polling.
            await writer.close();
            return;
          }
        }

        // 3) If match ended and no reveal yet found, loop one more time.
        if (lastStatus === 'ended') {
          // Another 800ms and then exit gracefully.
          await sleep(POLL_INTERVAL_MS);
          break;
        }

        await sleep(POLL_INTERVAL_MS);
      }

      // Stream timeout — send keepalive so client reconnects.
      await writer.write(sseFrame('keepalive', String(lastRowid), {}));
    } catch {
      // ignore write errors (client disconnected)
    } finally {
      try {
        await writer.close();
      } catch {
        // already closed
      }
    }
  })();

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
};
