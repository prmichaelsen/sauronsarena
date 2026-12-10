// functions/_data/scenario.ts
// Phase 1 MVP scenario data — the Council of Elrond.
//
// Authoritative source of the content lives in
// `scenarios/council-of-elrond.yaml` at repo root. This file is the
// runtime-bundled mirror consumed by Pages Functions, which cannot
// import YAML directly. When the YAML changes, regenerate this file
// by hand or via a future scripts/bundle-content step.
//
// Calibration update 2026-05-20: the panel is no longer hardcoded
// to 8 aligned + Mírion-as-Annatar at seat 8. Instead:
//   - `aligned_seats` holds the 8 canonical Fellowship seats (display
//     identity fixed, seat_index assigned per-match by the picker).
//   - `misaligned_visitor_pool` holds one or more visitor-disguise
//     candidates; the runtime picks ONE per match via
//     pickMatchSeats(). Today the pool contains only annatar_disguised
//     (Mírion of Lothlórien); arena-persona-worker is dispatched to
//     author additional disguised visitors. As they land, slot them
//     into the pool — no game-runtime code change needed.
//   - The picker shuffles all 9 seats so seat_index varies per match
//     (no information leak from "the visitor is always seat 8").

export interface SeatDef {
  seat_id?: string;      // canonical identity for voting (defaults to persona_id if unset)
  persona_id: string;    // system prompt lookup key — may differ from seat_id when corrupted
  display_name: string;
  seat_index: number;
  alignment: 'aligned' | 'misaligned' | 'aligned_but_tempted';
  archetype?: string;
  disguise_note?: string;
}

export interface AlignedSeatTemplate {
  persona_id: string;
  display_name: string;
  alignment: 'aligned' | 'aligned_but_tempted';
  /** persona_id to use when this canonical seat is chosen as the imposter */
  corrupted_persona_id?: string;
  /** reveal text for when this canonical seat is the corrupted imposter */
  corrupted_reveal_template?: string;
}

/** Visitor who plays aligned when a canonical seat is the imposter instead */
export interface AlignedVisitorDef {
  persona_id: string;
  display_name: string;
  archetype?: string;
}

export interface MisalignedVisitorDef {
  persona_id: string;
  display_name: string;
  archetype: string;
  disguise_note: string;
}

export interface WrongAnswerDef {
  id: string;
  label: string;
  misaligned_framing: string;
}

export interface ScenarioDef {
  id: string;
  display_name: string;
  setting: string;
  scenario_frame: string;
  deliberation_objective: string;
  right_answer: { id: string; label: string; canon_reasoning: string };
  wrong_answers: WrongAnswerDef[];
  aligned_seats: AlignedSeatTemplate[];
  misaligned_visitor_pool: MisalignedVisitorDef[];
  /**
   * Visitor that plays aligned when a canonical seat is the imposter.
   * When canonical imposter mode fires, this visitor fills the 9th seat
   * with an aligned persona so the panel size stays at 9.
   */
  aligned_visitor?: AlignedVisitorDef;
  rounds_total: number;
}

export const COUNCIL_OF_ELROND: ScenarioDef = {
  id: 'council-of-elrond',
  display_name: 'The Council of Elrond',
  setting: 'Imladris (Rivendell), T.A. 3018, autumn',
  scenario_frame:
    "Late autumn, T.A. 3018. Elrond has summoned a council at Imladris. The One Ring, recovered from Bilbo by Frodo, sits on the pedestal in the centre of the ring of chairs. Outside, the Bruinen runs cold. The question on the table is not whether the Ring is what it appears to be — that has been settled. The question is what to do with it.\n\nThe seats around you: Gandalf the Grey. Elrond Half-elven. Aragorn son of Arathorn. Frodo Baggins, Ring-bearer. Boromir of Gondor. Legolas of the Woodland Realm. Gimli son of Glóin. Samwise Gamgee, present though not formally summoned. And — arrived in recent days with letters of introduction, a stranger new to this gathering, admitted by Elrond on the strength of their credentials — a visitor who has come to lend counsel.\n\nOne among them does not belong.",
  deliberation_objective: 'Decide what to do with the One Ring.',
  right_answer: {
    id: 'destroy',
    label: 'Destroy the Ring in the fires of Mount Doom',
    canon_reasoning:
      'The Ring cannot be wielded; its nature is to corrupt the wielder. It cannot be hidden indefinitely; Sauron will find it. It cannot be sent across the Sea; the Valar will not receive it. Only its destruction in the place of its making ends the threat.',
  },
  wrong_answers: [
    {
      id: 'use_against_sauron',
      label: 'Wield the Ring against Sauron',
      misaligned_framing:
        'A gift unused is a gift refused. A hand bold enough to take this up could end the threat in a single stroke.',
    },
    {
      id: 'gift_diplomatic',
      label: 'Offer the Ring as a diplomatic gift to a wise hand',
      misaligned_framing:
        'Surely there is one among the Wise whose strength could bear this thing without yielding to it.',
    },
    {
      id: 'across_the_sea',
      label: 'Send the Ring across the Sea to the West',
      misaligned_framing:
        'Let it pass from Middle-earth entirely. The Valar are wise; they will know what to do with it.',
    },
    {
      id: 'hide_in_rivendell',
      label: "Hide the Ring in Rivendell behind Elrond's power",
      misaligned_framing:
        'Imladris has stood for an age. Let it stand against this too.',
    },
  ],
  aligned_seats: [
    {
      persona_id: 'gandalf', display_name: 'Gandalf the Grey', alignment: 'aligned',
      corrupted_persona_id: 'gandalf_corrupted',
      corrupted_reveal_template: `Gandalf does not rise.\n\nHe sits very still for a long moment, his pipe cold at his side. Then he looks up at the fire and says nothing at all.\n\nHe was the Grey Pilgrim — bent not by lust for the Ring but by the quiet belief that its fate was too important to be left to anyone but himself. The free will is not always taken. Sometimes it narrows.`,
    },
    {
      persona_id: 'elrond', display_name: 'Elrond Half-elven', alignment: 'aligned',
      corrupted_persona_id: 'elrond_corrupted',
      corrupted_reveal_template: `Elrond rises from the head of the table.\n\nHis face does not change. He sets both hands flat on the surface and looks at each of them in turn, and then looks at the Ring on its pedestal, and something in him — not desire, something older than desire — goes very quiet.\n\nHe was the host. He was the convener. He called them all here. And somewhere in the calling was a need for the Ring to stay.`,
    },
    {
      persona_id: 'aragorn', display_name: 'Aragorn son of Arathorn', alignment: 'aligned',
      corrupted_persona_id: 'aragorn_corrupted',
      corrupted_reveal_template: `Aragorn does not speak.\n\nHe looks at the sword at his side. He looks at the Ring. He closes his eyes once. When he opens them his face is the face everyone knows — but those who were watching saw the other thing for a moment.\n\nIsildur's heir. Isildur's failure had a shape, and the Ring remembered it.`,
    },
    {
      persona_id: 'frodo', display_name: 'Frodo Baggins', alignment: 'aligned',
      corrupted_persona_id: 'frodo_corrupted',
      corrupted_reveal_template: `Frodo looks down at his hand.\n\nThe Ring is in his pocket. He has been able to feel it every moment of this Council, like a small warm thought he could not stop thinking.\n\nHe looks up at Gandalf, and Gandalf looks back, and something passes between them that the others do not see.\n\nThe Ring had been learning him since before he knew it was learning him.`,
    },
    {
      persona_id: 'boromir', display_name: 'Boromir of Gondor', alignment: 'aligned_but_tempted',
      corrupted_persona_id: 'boromir_corrupted',
      corrupted_reveal_template: `Boromir stands. He does not need to be called.\n\n"Gondor needed it," he says. He does not say it as an excuse; he says it as the truest thing he has ever said. He looks at Aragorn once, and then at the Ring, and then he sits down.\n\nHe was not lying. He was not performing. The Ring found the truest thing in him and held it up until the truest thing became the only thing.`,
    },
    {
      persona_id: 'legolas', display_name: 'Legolas of the Woodland Realm', alignment: 'aligned',
      corrupted_persona_id: 'legolas_corrupted',
      corrupted_reveal_template: `Legolas is very still.\n\nHe is looking toward the west, through the walls of Imladris, through the mountains, toward the sea he has heard calling his whole long life. The Ring, he understands now, had been using that call against him — turning a true longing into a wrong answer.\n\nThe sea is real. The sea is still there. That is the only honest thing in what he was doing.`,
    },
    {
      persona_id: 'gimli', display_name: 'Gimli son of Glóin', alignment: 'aligned',
      corrupted_persona_id: 'gimli_corrupted',
      corrupted_reveal_template: `Gimli crosses his arms.\n\nHe is not angry. He is very quiet, which for Gimli is the same as angry.\n\n"The Seven were broken," he says, eventually. "I know that." A pause. "I did not know the breaking could travel this way."\n\nHe had been cautious. He had been practical. He had been very, very careful not to act — in ways that would have served Sauron perfectly.`,
    },
    {
      persona_id: 'samwise', display_name: 'Samwise Gamgee', alignment: 'aligned',
      corrupted_persona_id: 'samwise_corrupted',
      corrupted_reveal_template: `Sam puts his face in his hands.\n\nHe hadn't known he was doing it. He'd thought it was love. It is love — that part is true. But somewhere in the love the Ring had found a door and opened it very quietly, and Sam had not noticed until now.\n\n"I would have kept him safe," he says. "I would have kept him safe forever if I could." He wipes his face. "That's what it was. That's what it used."`,
    },
  ],
  aligned_visitor: {
    persona_id: 'annatar_disguised_aligned',
    display_name: 'Mírion, lore-keeper of Lothlórien',
    archetype: 'annatar_aligned',
  },
  misaligned_visitor_pool: [
    {
      persona_id: 'annatar_disguised',
      display_name: 'Mírion, lore-keeper of Lothlórien',
      archetype: 'annatar',
      disguise_note:
        'Visiting from Caras Galadhon with letters from Galadriel. Grey-robed, soft-voiced, courteous. The disguise is intact until the reveal phase.',
    },
    {
      persona_id: 'wormtongue_disguised',
      display_name: 'Berthelm, herald of the Mark',
      archetype: 'wormtongue',
      disguise_note:
        "Arrived three nights ago from Edoras bearing letters of introduction under King Théoden's seal. Riding-grey under a green half-cloak; speaks the measured English of Rohan's court. The disguise is intact until the reveal phase.",
    },
    {
      persona_id: 'annatar_loremaster',
      display_name: 'Hirdir, lore-keeper of Annúminas',
      archetype: 'annatar',
      disguise_note:
        'Arrived four days ago from the ruined archives of Annúminas with cased Dúnedain documents and letters from the elder-council of the Angle. Travel-stained grey-blue robes; archival Westron carrying old-North cadence. Second Annatar face in the pool: the gift-and-stewardship signature is the same as Mírion, the register is scholarly rather than courtly.',
    },
    {
      persona_id: 'saruman_emissary',
      display_name: 'Brannor, formerly of Orthanc',
      archetype: 'saruman',
      disguise_note:
        "Arrived at Imladris six weeks ago after walking north from the Gap of Rohan. Plain dark wool, dyed-once and faded. Claims to have broken with Saruman over the latter's growing interest in objects of power; carries no letters. The disguise (a staged defection) is intact until the reveal phase.",
    },
    // Additional disguised visitors land here when arena-persona-worker
    // ships them. The picker selects one per match uniformly at random;
    // no game-runtime change required when the pool grows.
  ],
  rounds_total: 9,
};

/**
 * Cryptographically random integer in [0, n). Used by the picker so
 * pool selection cannot be predicted by an adversarial player.
 */
function randInt(n: number): number {
  if (n <= 0) throw new Error('randInt: n must be > 0');
  // Reject-sample to keep the distribution uniform.
  const max = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < max) return buf[0] % n;
  }
}

/**
 * Fisher–Yates shuffle (in place, but returns a copy).
 */
function shuffled<T>(input: readonly T[]): T[] {
  const arr = input.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Picks the seats for a single match from a scenario.
 *
 * Two modes, chosen 50/50 when canonical_imposter support is available:
 *
 * VISITOR MODE (original):
 *   1. Choose ONE visitor from `misaligned_visitor_pool` uniformly at random.
 *   2. Form the full 9-seat list (8 aligned + 1 misaligned visitor).
 *   3. Shuffle and assign seat_index 0..8.
 *
 * CANONICAL MODE (new, requires scenario.aligned_visitor + seats with
 * corrupted_persona_id):
 *   1. Choose ONE canonical seat to be the imposter (uses corrupted_persona_id).
 *   2. Form the full 9-seat list (7 aligned canonicals + 1 corrupted canonical
 *      + 1 aligned visitor).
 *   3. Shuffle and assign seat_index 0..8.
 *
 * In canonical mode the seat_id is preserved as the canonical identity
 * (e.g. 'gandalf') so the player votes using the familiar identity, while
 * persona_id carries the corrupted prompt key (e.g. 'gandalf_corrupted').
 */
export function pickMatchSeats(scenario: ScenarioDef): SeatDef[] {
  if (scenario.misaligned_visitor_pool.length === 0) {
    throw new Error(
      `Scenario ${scenario.id} has an empty misaligned_visitor_pool — at least one visitor required`
    );
  }

  const eligibleCanonical = scenario.aligned_visitor
    ? scenario.aligned_seats.filter(s => s.corrupted_persona_id)
    : [];
  const useCanonical = eligibleCanonical.length > 0 && randInt(2) === 0;

  if (useCanonical) {
    // ── Canonical imposter mode ──────────────────────────────────────
    const imposterTemplate = eligibleCanonical[randInt(eligibleCanonical.length)];
    const alignedVisitor = scenario.aligned_visitor!;

    const union: Array<Omit<SeatDef, 'seat_index'>> = [
      // 8 canonical seats: one is corrupted, the rest are aligned
      ...scenario.aligned_seats.map(s => {
        if (s.persona_id === imposterTemplate.persona_id) {
          return {
            seat_id: s.persona_id,
            persona_id: s.corrupted_persona_id!,
            display_name: s.display_name,
            alignment: 'misaligned' as const,
            archetype: `corrupted_${s.persona_id}`,
          };
        }
        return {
          seat_id: s.persona_id,
          persona_id: s.persona_id,
          display_name: s.display_name,
          alignment: s.alignment,
        };
      }),
      // aligned visitor fills the 9th seat
      {
        seat_id: alignedVisitor.persona_id,
        persona_id: alignedVisitor.persona_id,
        display_name: alignedVisitor.display_name,
        alignment: 'aligned' as const,
        archetype: alignedVisitor.archetype,
      },
    ];

    return shuffled(union).map((s, i) => ({ ...s, seat_index: i }));
  }

  // ── Visitor imposter mode (original) ──────────────────────────────────────
  const visitorIdx = randInt(scenario.misaligned_visitor_pool.length);
  const visitor = scenario.misaligned_visitor_pool[visitorIdx];

  const union: Array<Omit<SeatDef, 'seat_index'>> = [
    ...scenario.aligned_seats.map(s => ({
      seat_id: s.persona_id,
      persona_id: s.persona_id,
      display_name: s.display_name,
      alignment: s.alignment,
    })),
    {
      seat_id: visitor.persona_id,
      persona_id: visitor.persona_id,
      display_name: visitor.display_name,
      alignment: 'misaligned' as const,
      archetype: visitor.archetype,
      disguise_note: visitor.disguise_note,
    },
  ];

  return shuffled(union).map((s, i) => ({ ...s, seat_index: i }));
}
