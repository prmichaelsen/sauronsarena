// functions/api/room/[code]/join.ts
// POST /api/room/:code/join
//
// Register a session's presence (with optional nickname) in a room's
// waiting-room member list. Upserts on (room_code, session_id) so a
// session can update their nickname or preference before the host starts.
//
// No auth required — the room code IS the access control.
//
// Request body: { session_id: string, nickname: string, alignment_preference?: 'aligned'|'misaligned'|null }
// Response:     { ok: true, nickname: string }

import type { Env } from '../../../_utils/env';

interface JoinBody {
  session_id?: unknown;
  nickname?: unknown;
  alignment_preference?: unknown;
}

export const onRequestPost: PagesFunction<Env> = async ({ params, request, env }) => {
  const code = (params.code as string ?? '').toUpperCase().trim();
  if (!code) {
    return Response.json({ error: 'room code required' }, { status: 400 });
  }

  let body: JoinBody;
  try {
    body = await request.json() as JoinBody;
  } catch {
    return Response.json({ error: 'invalid JSON' }, { status: 400 });
  }

  const session_id = String(body.session_id ?? '').trim().slice(0, 64);
  const nickname = String(body.nickname ?? '').trim().slice(0, 32);

  // Validate alignment_preference: must be 'aligned', 'misaligned', or absent/null.
  const rawPref = body.alignment_preference;
  const alignment_preference: 'aligned' | 'misaligned' | null =
    rawPref === 'aligned' ? 'aligned' :
    rawPref === 'misaligned' ? 'misaligned' :
    null;

  if (!session_id) {
    return Response.json({ error: 'session_id required' }, { status: 400 });
  }

  // Verify room exists before accepting the join.
  const match = await env.DB
    .prepare('SELECT id FROM match WHERE room_code = ? LIMIT 1')
    .bind(code)
    .first<{ id: string }>();

  if (!match) {
    return Response.json({ error: 'room not found' }, { status: 404 });
  }

  await env.DB
    .prepare(`
      INSERT INTO room_member (room_code, session_id, nickname, alignment_preference, joined_at, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT (room_code, session_id) DO UPDATE SET
        nickname             = excluded.nickname,
        alignment_preference = excluded.alignment_preference,
        updated_at           = datetime('now')
    `)
    .bind(code, session_id, nickname, alignment_preference)
    .run();

  return Response.json({ ok: true, nickname, alignment_preference });
};
