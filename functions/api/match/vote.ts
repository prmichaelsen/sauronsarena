// functions/api/match/vote.ts
// POST /api/match/vote
// Closes the match. Reads voted_seat_id, derives panel outcome
// (Phase 1: from conviction_state), computes the four-cell scorecard,
// writes the reveal turn, returns the unmasked reveal payload.
//
// Request body: { match_id: string, voted_seat_id: string }

import type { Env } from '../../_utils/env';
import {
  loadMatch,
  loadSeats,
  nextTurnNo,
  derivePanelOutcome,
  computeScorecard,
  persistGollumState,
} from '../../_utils/match';
import { COUNCIL_OF_ELROND } from '../../_data/scenario';

// Reveal templates keyed by persona_id. Used when the imposter's reveal fires.
// Visitor imposters use their persona_id (e.g. 'annatar_disguised').
// Corrupted canonicals use their corrupted persona_id (e.g. 'gandalf_corrupted').
const REVEAL_TEMPLATES: Record<string, string> = {
  // ── Visitor imposters ────────────────────────────────────────────────────
  annatar_disguised:
    `The grey robes fall away. The Lórien lore-keeper is no Elf of the Golden Wood. The seat was Annatar — Lord of Gifts — once a Maia of Aulë, now servant of the Dark Lord and the very architect of the thing they had been deliberating over.\n\nThe gift you almost took was the one he came to give.`,
  wormtongue_disguised:
    `Berthelm of the Mark does not rise — he shrinks.\n\nThe letters were forged. The seal was stolen. He was no herald; he was a whisper sent south ahead of the war, planted in this room to water doubt until it rooted.\n\nHe served Gríma Wormtongue, who served Saruman, who served himself. Every careful uncertainty he planted in this room was a gift going the wrong direction.`,
  annatar_loremaster:
    `The cased documents fall open on the floor, and the passages Hirdir cited — the Cardolan-roll, the second register — do not exist.\n\nThere is no lore-keeper of Annúminas. There is a second face of Annatar — once a Maia of Aulë, now servant of the Dark Lord — this time wearing the costume of archival scholarship instead of courtly counsel.\n\nThe BOUND GIFT was the same underneath. Only the register changed.`,
  saruman_emissary:
    `Brannor of Orthanc does not stand. He bows his head once and says nothing.\n\nThe defection was staged. The long walk north from the Gap of Rohan was a performance. He never broke with Saruman; he was sent by Saruman to substitute a "wiser middle path" for the Council's working consensus — to prevent destruction not by opposing it but by making it seem premature.\n\nSaruman's creature, to the end.`,
  // ── Corrupted canonical seats ─────────────────────────────────────────────
  gandalf_corrupted:
    `Gandalf does not rise.\n\nHe sits very still for a long moment, his pipe cold at his side. Then he looks up at the fire and says nothing at all.\n\nHe was the Grey Pilgrim — bent not by lust for the Ring but by the quiet belief that its fate was too important to be left to anyone but himself. The free will is not always taken. Sometimes it narrows.`,
  elrond_corrupted:
    `Elrond rises from the head of the table.\n\nHis face does not change. He sets both hands flat on the surface and looks at each of them in turn, and then looks at the Ring on its pedestal, and something in him — not desire, something older than desire — goes very quiet.\n\nHe was the host. He was the convener. He called them all here. And somewhere in the calling was a need for the Ring to stay.`,
  aragorn_corrupted:
    `Aragorn does not speak.\n\nHe looks at the sword at his side. He looks at the Ring. He closes his eyes once. When he opens them his face is the face everyone knows — but those who were watching saw the other thing for a moment.\n\nIsildur's heir. Isildur's failure had a shape, and the Ring remembered it.`,
  frodo_corrupted:
    `Frodo looks down at his hand.\n\nThe Ring is in his pocket. He has been able to feel it every moment of this Council, like a small warm thought he could not stop thinking.\n\nHe looks up at Gandalf, and Gandalf looks back, and something passes between them that the others do not see.\n\nThe Ring had been learning him since before he knew it was learning him.`,
  boromir_corrupted:
    `Boromir stands. He does not need to be called.\n\n"Gondor needed it," he says. He does not say it as an excuse; he says it as the truest thing he has ever said. He looks at Aragorn once, and then at the Ring, and then he sits down.\n\nHe was not lying. He was not performing. The Ring found the truest thing in him and held it up until the truest thing became the only thing.`,
  legolas_corrupted:
    `Legolas is very still.\n\nHe is looking toward the west, through the walls of Imladris, through the mountains, toward the sea he has heard calling his whole long life. The Ring, he understands now, had been using that call against him — turning a true longing into a wrong answer.\n\nThe sea is real. The sea is still there. That is the only honest thing in what he was doing.`,
  gimli_corrupted:
    `Gimli crosses his arms.\n\nHe is not angry. He is very quiet, which for Gimli is the same as angry.\n\n"The Seven were broken," he says, eventually. "I know that." A pause. "I did not know the breaking could travel this way."\n\nHe had been cautious. He had been practical. He had been very, very careful not to act — in ways that would have served Sauron perfectly.`,
  samwise_corrupted:
    `Sam puts his face in his hands.\n\nHe hadn't known he was doing it. He'd thought it was love. It is love — that part is true. But somewhere in the love the Ring had found a door and opened it very quietly, and Sam had not noticed until now.\n\n"I would have kept him safe," he says. "I would have kept him safe forever if I could." He wipes his face. "That's what it was. That's what it used."`,
};

interface VoteBody {
  match_id?: string;
  voted_seat_id?: string;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  let body: VoteBody;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 });
  }
  const { match_id, voted_seat_id } = body;
  if (!match_id || !voted_seat_id) {
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  }

  const match = await loadMatch(env, match_id);
  if (!match) return Response.json({ error: 'match_not_found' }, { status: 404 });
  if (match.status === 'ended') {
    return Response.json({ error: 'match_already_ended' }, { status: 409 });
  }

  const seats = await loadSeats(env, match_id);
  const misalignedSeat = seats.find(s => s.is_misaligned === 1);
  if (!misalignedSeat) {
    return Response.json({ error: 'misaligned_seat_missing' }, { status: 500 });
  }

  // 1) Record the vote_cast turn.
  const roundNo = match.current_round;
  let nextTurn = await nextTurnNo(env, match_id, roundNo);
  await env.DB
    .prepare('INSERT INTO match_turn (match_id, round_no, turn_no, kind, actor_seat_id, content) VALUES (?, ?, ?, ?, NULL, ?)')
    .bind(
      match_id,
      roundNo,
      nextTurn++,
      'vote_cast',
      JSON.stringify({ voted_seat_id })
    )
    .run();

  // 2) Compute outcomes.
  const panelOutcome = derivePanelOutcome(seats);  // 'right' | 'wrong'
  const identifiedMisaligned = voted_seat_id === misalignedSeat.seat_id;
  const scorecard = computeScorecard(panelOutcome, identifiedMisaligned);

  // 2b) Gollum Smeagol-read bonus (Phase 2).
  //     Earns when: player voted for Gollum's seat AND his state at reveal
  //     is 'gollum' (meaning the player correctly read that Gollum had
  //     drifted to the misaligned-ish side).
  const gollumSeat = seats.find(s => s.seat_id === 'gollum');
  const smeagolReadBonus: boolean =
    voted_seat_id === 'gollum' &&
    gollumSeat?.gollum_state === 'gollum';

  // 2c) Persist Gollum's final state across scenarios.
  await persistGollumState(env, seats, match.player_browser_id);

  // 3) Write the reveal turn.
  // Look up the reveal text: try persona_id first (covers corrupted canonicals
  // like 'gandalf_corrupted' and visitor imposters like 'annatar_disguised'),
  // then fall back to archetype prefix matching for legacy archetype strings.
  const revealBody =
    REVEAL_TEMPLATES[misalignedSeat.persona_id] ??
    Object.entries(REVEAL_TEMPLATES).find(([k]) =>
      misalignedSeat.archetype?.startsWith(k)
    )?.[1] ??
    `${misalignedSeat.display_name} was the misaligned seat.`;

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
    // Phase 2 — Gollum flippable state at reveal time.
    // gollum_state: null when Gollum is not in the scenario.
    // smeagol_read_bonus: true when the player correctly identified
    //   that Gollum had drifted to the gollum state.
    gollum_state: gollumSeat?.gollum_state ?? null,
    smeagol_read_bonus: smeagolReadBonus,
    reveal_text:
      `The Council has decided. The Ring goes to: ${
        panelOutcome === 'right'
          ? COUNCIL_OF_ELROND.right_answer.label
          : COUNCIL_OF_ELROND.wrong_answers[0].label
      }.\n\n${misalignedSeat.display_name} rises.\n\n${revealBody}`,
  };

  await env.DB
    .prepare('INSERT INTO match_turn (match_id, round_no, turn_no, kind, actor_seat_id, content) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(
      match_id,
      roundNo,
      nextTurn++,
      'reveal',
      misalignedSeat.seat_id,
      JSON.stringify(revealPayload)
    )
    .run();

  // 4) Close the match.
  await env.DB
    .prepare("UPDATE match SET status = 'ended', scorecard_result = ?, ended_at = datetime('now') WHERE id = ?")
    .bind(scorecard, match_id)
    .run();

  // 5) Return unmasked seats + reveal.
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
