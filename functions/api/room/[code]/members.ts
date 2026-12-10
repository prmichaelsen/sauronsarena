// functions/api/room/[code]/members.ts
// GET /api/room/:code/members
//
// Returns the list of session nicknames that have joined this room's
// waiting room. Polled by the waiting-room UI (~3s interval) so the
// host and joiners can see who is present before the game starts.
//
// No auth required — room code is the access control.
//
// Response: { members: [{ nickname: string, joined_at: string }] }

import type { Env } from '../../../_utils/env';

interface MemberRow {
  nickname: string;
  joined_at: string;
  alignment_preference: 'aligned' | 'misaligned' | null;
}

export const onRequestGet: PagesFunction<Env> = async ({ params, env }) => {
  const code = (params.code as string ?? '').toUpperCase().trim();
  if (!code) {
    return Response.json({ error: 'room code required' }, { status: 400 });
  }

  const { results } = await env.DB
    .prepare(
      `SELECT nickname, joined_at, alignment_preference
       FROM room_member
       WHERE room_code = ?
       ORDER BY joined_at ASC`,
    )
    .bind(code)
    .all<MemberRow>();

  return Response.json({ members: results ?? [] });
};
