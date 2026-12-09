// functions/api/room/[code]/join.ts
// POST /api/room/:code/join
//
// Register a session's presence (with optional nickname) in a room's
// waiting-room member list. Upserts on (room_code, session_id) so a
// session can update their nickname before the host starts.
//
// No auth required — the room code IS the access control.
//
// Request body: { session_id: string, nickname: string }
// Response:     { ok: true, nickname: string }

import type { Env } from '../../../_utils/env';

interface JoinBody {
  session_id?: unknown;
  nickname?: unknown;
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
      INSERT INTO room_member (room_code, session_id, nickname, joined_at, updated_at)
      VALUES (?, ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT (room_code, session_id) DO UPDATE SET
        nickname   = excluded.nickname,
        updated_at = datetime('now')
    `)
    .bind(code, session_id, nickname)
    .run();

  return Response.json({ ok: true, nickname });
};
