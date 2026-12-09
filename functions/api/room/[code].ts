// functions/api/room/[code].ts
// GET /api/room/:code — spectator snapshot for a match by room code.
//
// No auth required — the room code IS the access control. Anyone with
// the URL can spectate. Private turns (kind='private_ask_reply') are
// filtered; spectators only see public speeches and player actions.
//
// Returns the same public match payload shape as /api/match/start
// plus a 'turns' array for the full speech history so far.

import type { Env } from '../../_utils/env';

interface TurnRow {
  round_no: number;
  turn_no: number;
  kind: string;
  actor_seat_id: string | null;
  content: string;
}

interface SeatRow {
  seat_id: string;
  display_name: string;
  seat_index: number;
  conviction_state: string;
}

interface MatchRow {
  id: string;
  scenario_id: string;
  status: string;
  current_round: number;
}

export const onRequestGet: PagesFunction<Env> = async ({ params, env }) => {
  const code = (params.code as string ?? '').toUpperCase().trim();
  if (!code) {
    return Response.json({ error: 'room code required' }, { status: 400 });
  }

  // Look up match by room_code.
  const match = await env.DB
    .prepare(
      `SELECT id, scenario_id, status, current_round
       FROM match WHERE room_code = ? LIMIT 1`,
    )
    .bind(code)
    .first<MatchRow>();

  if (!match) {
    return Response.json({ error: 'room not found' }, { status: 404 });
  }

  // Load public seat data (no archetype / is_misaligned exposed).
  const { results: seatRows } = await env.DB
    .prepare(
      `SELECT seat_id, display_name, seat_index, conviction_state
       FROM match_seat WHERE match_id = ? ORDER BY seat_index ASC`,
    )
    .bind(match.id)
    .all<SeatRow>();

  // Load all turns, excluding private ones.
  const { results: turnRows } = await env.DB
    .prepare(
      `SELECT round_no, turn_no, kind, actor_seat_id, content
       FROM match_turn
       WHERE match_id = ?
         AND kind != 'private_ask_reply'
       ORDER BY round_no ASC, turn_no ASC`,
    )
    .bind(match.id)
    .all<TurnRow>();

  // Build seat lookup map for display_name resolution.
  const seatMap = new Map<string, string>();
  for (const s of seatRows ?? []) {
    seatMap.set(s.seat_id, s.display_name);
  }

  // Transform turns into the PanelTurn shape the client expects.
  const turns = (turnRows ?? [])
    .filter((t) => ['panel_speech', 'player_ask', 'player_defend',
                     'player_expel', 'player_call_vote'].includes(t.kind))
    .map((t) => ({
      seat_id: t.actor_seat_id ?? '__player__',
      display_name: t.actor_seat_id
        ? (seatMap.get(t.actor_seat_id) ?? t.actor_seat_id)
        : 'you',
      content: t.content,
      round_no: t.round_no,
    }));

  const seats = (seatRows ?? []).map((s) => ({
    seat_id: s.seat_id,
    display_name: s.display_name,
    seat_index: s.seat_index,
  }));

  // Max rowid in match_turn for this match — used by the SSE stream
  // to know where to start, avoiding replay of historical turns.
  const lastRowidRow = await env.DB
    .prepare(`SELECT MAX(rowid) AS max_rowid FROM match_turn WHERE match_id = ?`)
    .bind(match.id)
    .first<{ max_rowid: number | null }>();

  return Response.json({
    match_id: match.id,
    room_code: code,
    status: match.status,
    current_round: match.current_round,
    last_rowid: lastRowidRow?.max_rowid ?? 0,
    scenario: {
      id: match.scenario_id,
      display_name: 'The Council of Elrond',
      objective: 'What to do with the One Ring',
      frame: '',
      rounds_total: 9,
    },
    seats,
    turns,
  });
};
