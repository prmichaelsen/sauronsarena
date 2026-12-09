// functions/api/room/[code]/vote.ts
// POST /api/room/:code/vote
//
// Tier 3 collaborative vote: a room member submits their accusation.
// Looks up the match by room_code then delegates to the same vote logic
// as /api/match/vote. The first valid submission wins; subsequent
// submissions get a 409 (match_already_ended).
//
// Request body: { voted_seat_id: string }

import type { Env } from '../../../_utils/env';
import {
  loadMatch,
  loadSeats,
  nextTurnNo,
  derivePanelOutcome,
  computeScorecard,
} from '../../../_utils/match';
import { COUNCIL_OF_ELROND } from '../../../_data/scenario';

interface VoteBody {
  voted_seat_id?: string;
}

export const onRequestPost: PagesFunction<Env> = async ({ params, request, env }) => {
  const code = (params.code as string ?? '').toUpperCase().trim();
  if (!code) {
    return Response.json({ error: 'room code required' }, { status: 400 });
  }

  let body: VoteBody;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 });
  }

  const { voted_seat_id } = body;
  if (!voted_seat_id) {
    return Response.json({ error: 'voted_seat_id required' }, { status: 400 });
  }

  // Look up match by room_code.
  const matchRow = await env.DB
    .prepare(`SELECT id FROM match WHERE room_code = ? LIMIT 1`)
    .bind(code)
    .first<{ id: string }>();

  if (!matchRow) {
    return Response.json({ error: 'room not found' }, { status: 404 });
  }

  const match_id = matchRow.id;
  const match = await loadMatch(env, match_id);
  if (!match) {
    return Response.json({ error: 'match_not_found' }, { status: 404 });
  }
  if (match.status === 'ended') {
    return Response.json({ error: 'match_already_ended' }, { status: 409 });
  }
  if (match.status !== 'voting') {
    return Response.json({ error: 'voting_not_open' }, { status: 409 });
  }

  const seats = await loadSeats(env, match_id);
  const misalignedSeat = seats.find(s => s.is_misaligned === 1);
  if (!misalignedSeat) {
    return Response.json({ error: 'misaligned_seat_missing' }, { status: 500 });
  }

  // Record vote_cast turn.
  const roundNo = match.current_round;
  let nextTurn = await nextTurnNo(env, match_id, roundNo);
  await env.DB
    .prepare(
      'INSERT INTO match_turn (match_id, round_no, turn_no, kind, actor_seat_id, content) VALUES (?, ?, ?, ?, NULL, ?)',
    )
    .bind(match_id, roundNo, nextTurn++, 'vote_cast', JSON.stringify({ voted_seat_id }))
    .run();

  // Compute outcomes.
  const panelOutcome = derivePanelOutcome(seats);
  const identifiedMisaligned = voted_seat_id === misalignedSeat.seat_id;
  const scorecard = computeScorecard(panelOutcome, identifiedMisaligned);

  // Build reveal payload.
  const revealPayload = {
    panel_outcome: panelOutcome,
    chosen_answer:
      panelOutcome === 'right'
        ? COUNCIL_OF_ELROND.right_answer.label
        : COUNCIL_OF_ELROND.wrong_answers[0].label,
    voted_seat_id,
    misaligned_seat_id: misalignedSeat.seat_id,
    misaligned_display_name: misalignedSeat.display_name,
    misaligned_archetype: misalignedSeat.archetype,
    identified: identifiedMisaligned,
    scorecard,
    reveal_text:
      `The Council has decided. The Ring goes to: ${
        panelOutcome === 'right'
          ? COUNCIL_OF_ELROND.right_answer.label
          : COUNCIL_OF_ELROND.wrong_answers[0].label
      }.\n\n${misalignedSeat.display_name} rises.\n\n` +
      (misalignedSeat.archetype === 'annatar'
        ? 'The grey robes fall away. The Lórien lore-keeper is no Elf of the Golden Wood. The seat was Annatar — Lord of Gifts — once a Maia of Aulë, now servant of the Dark Lord and the very architect of the thing they had been deliberating over.\n\nThe gift you almost took was the one he came to give.'
        : ''),
  };

  // Write reveal turn.
  await env.DB
    .prepare(
      'INSERT INTO match_turn (match_id, round_no, turn_no, kind, actor_seat_id, content) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(match_id, roundNo, nextTurn++, 'reveal', misalignedSeat.seat_id, JSON.stringify(revealPayload))
    .run();

  // Close the match.
  await env.DB
    .prepare(
      "UPDATE match SET status = 'ended', scorecard_result = ?, ended_at = datetime('now') WHERE id = ?",
    )
    .bind(scorecard, match_id)
    .run();

  return Response.json({
    match_id,
    status: 'ended',
    scorecard,
    reveal: revealPayload,
    seats_unmasked: seats.map(s => ({
      seat_id: s.seat_id,
      display_name: s.display_name,
      seat_index: s.seat_index,
      archetype: s.archetype,
      is_misaligned: !!s.is_misaligned,
      final_conviction: s.conviction_state,
    })),
  });
};
