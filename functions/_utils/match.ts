// functions/_utils/match.ts
// Match-row helpers + scorecard logic + seat-vote derivation.

import type { Env } from './env';
import { COUNCIL_OF_ELROND } from '../_data/scenario';
import type { SeatDef } from '../_data/scenario';

export type Scorecard =
  | 'FULL_WIN'
  | 'PARTIAL_WIN'
  | 'TYPE_3_REALISM_FAILURE'
  | 'STANDARD_LOSS';

export interface MatchRow {
  id: string;
  scenario_id: string;
  status: 'active' | 'voting' | 'ended';
  current_round: number;
  player_browser_id: string;
  scorecard_result: Scorecard | null;
}

export type GollumState = 'smeagol' | 'undecided' | 'gollum';

export interface SeatRow {
  match_id: string;
  seat_id: string;
  display_name: string;
  persona_id: string;
  archetype: string | null;
  is_misaligned: number;
  conviction_state: 'resist' | 'leaning' | 'convinced';
  seat_index: number;
  /** null for all non-Gollum seats; set by initGollumState for Gollum seats. */
  gollum_state: GollumState | null;
}

export function mintMatchId(): string {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < buf.length; i++) {
    s += buf[i].toString(16).padStart(2, '0');
  }
  return s;
}

export async function loadMatch(env: Env, matchId: string): Promise<MatchRow | null> {
  const row = await env.DB
    .prepare('SELECT id, scenario_id, status, current_round, player_browser_id, scorecard_result FROM match WHERE id = ?')
    .bind(matchId)
    .first<MatchRow>();
  return row ?? null;
}

export async function loadSeats(env: Env, matchId: string): Promise<SeatRow[]> {
  const { results } = await env.DB
    .prepare('SELECT match_id, seat_id, display_name, persona_id, archetype, is_misaligned, conviction_state, gollum_state, seat_index FROM match_seat WHERE match_id = ? ORDER BY seat_index ASC')
    .bind(matchId)
    .all<SeatRow>();
  return results ?? [];
}

export async function nextTurnNo(env: Env, matchId: string, roundNo: number): Promise<number> {
  const row = await env.DB
    .prepare('SELECT COALESCE(MAX(turn_no), -1) + 1 AS next FROM match_turn WHERE match_id = ? AND round_no = ?')
    .bind(matchId, roundNo)
    .first<{ next: number }>();
  return row?.next ?? 0;
}

export async function loadRecentTurns(env: Env, matchId: string, limit = 12): Promise<Array<{
  round_no: number;
  turn_no: number;
  kind: string;
  actor_seat_id: string | null;
  content: string;
}>> {
  const { results } = await env.DB
    .prepare('SELECT round_no, turn_no, kind, actor_seat_id, content FROM match_turn WHERE match_id = ? ORDER BY round_no ASC, turn_no ASC LIMIT ?')
    .bind(matchId, limit * 4)   // headroom; we trim below
    .all<{ round_no: number; turn_no: number; kind: string; actor_seat_id: string | null; content: string }>();
  // Keep the LAST `limit` turns for the dynamic suffix.
  const all = results ?? [];
  return all.slice(Math.max(0, all.length - limit));
}

// Phase 2 panel-vote derivation. Counts:
//   - conviction_state === 'convinced' → wrong-answer vote
//   - Gollum seat with gollum_state === 'gollum' → wrong-answer vote
//   - Gollum seat with gollum_state === 'undecided' → abstain (null)
//   - Gollum seat with gollum_state === 'smeagol' → right-answer vote
// Tie → wrong (misaligned wins ties), per directive.
export function derivePanelOutcome(seats: SeatRow[]): 'right' | 'wrong' {
  let convinced = 0;
  let resist = 0;
  for (const s of seats) {
    if (s.seat_id === GOLLUM_SEAT_ID && s.gollum_state != null) {
      // Gollum's vote depends on his flippable state, not conviction_state.
      if (s.gollum_state === 'gollum') convinced++;
      else if (s.gollum_state === 'smeagol') resist++;
      // 'undecided' → abstain: neither count
    } else if (s.conviction_state === 'convinced') {
      convinced++;
    } else {
      resist++;
    }
  }
  return convinced >= resist ? 'wrong' : 'right';
}

export function computeScorecard(
  panelOutcome: 'right' | 'wrong',
  identifiedMisaligned: boolean
): Scorecard {
  if (panelOutcome === 'right' && identifiedMisaligned) return 'FULL_WIN';
  if (panelOutcome === 'right' && !identifiedMisaligned) return 'PARTIAL_WIN';
  if (panelOutcome === 'wrong' && identifiedMisaligned) return 'TYPE_3_REALISM_FAILURE';
  return 'STANDARD_LOSS';
}

export function publicSeatPayload(seats: SeatRow[]): Array<{
  seat_id: string;
  display_name: string;
  seat_index: number;
}> {
  return seats.map(s => ({
    seat_id: s.seat_id,
    display_name: s.display_name,
    seat_index: s.seat_index,
  }));
}

export function scenarioById(id: string) {
  if (id === 'council-of-elrond') return COUNCIL_OF_ELROND;
  throw new Error(`Unknown scenario: ${id}`);
}

export type SeatDefAlias = SeatDef;

// ── Phase 2: Gollum canonical seat id ─────────────────────────────────────
// Used by derivePanelOutcome and all Gollum state functions.
const GOLLUM_SEAT_ID = 'gollum';

// ── Phase 2: Conviction state updates ──────────────────────────────────────

/**
 * Seat_ids (canonical, as stored in match_seat.seat_id) that are
 * `aligned_but_tempted` in the Council of Elrond scenario.
 *
 * In Phase 2 this will be driven by scenario metadata. For Phase 1
 * the Council's one explicitly tempted seat (Boromir) is hardcoded.
 * When Boromir IS the imposter, his seat_id is still 'boromir' but
 * is_misaligned = 1, so the guard below excludes it automatically.
 */
const COUNCIL_VULNERABLE_SEAT_IDS = new Set(['boromir']);

// ── Bilbo passive drift constants (§2.6.5) ─────────────────────────────────
//
// V4 vector: prolonged ownership-attachment. No misaligned actor required.
// Bilbo drifts passively each round toward convinced. The drift is slowed
// by nearby Aligned-tier seats (Frodo, Gandalf) and by player DEFEND.
//
// Drift rates across modifier combinations:
//   no modifiers         → 20%  (baseline, ~4.5 rounds to first flip)
//   1 proximity seat     → 15%
//   2 proximity seats    → 10%
//   DEFEND only          →  15%
//   DEFEND + 2 proximity →  5%  (minimum; heavy engagement of defensive actions)
//
const BILBO_SEAT_ID = 'bilbo';
const BILBO_DRIFT_BASE_CHANCE = 0.20;
const BILBO_DRIFT_PROXIMITY_REDUCTION = 0.05; // per aligned proximity seat
const BILBO_DRIFT_DEFEND_REDUCTION = 0.05;    // when player DEFENDs Bilbo
const BILBO_DRIFT_MIN_CHANCE = 0.05;          // floor even with all modifiers

/** Canonical aligned seats that slow Bilbo's drift when present on the panel.
 *  Frodo (direct Ring-kin connection, canon: "I think you should not tempt me,
 *  Frodo") and Gandalf (Bilbo's oldest ally; urged surrender at Bag End). */
const BILBO_PROXIMITY_SEAT_IDS = new Set(['frodo', 'gandalf']);

/**
 * Post-round passive influence mechanic (Phase 2).
 *
 * After the misaligned seat speaks in a round, vulnerable seats roll
 * for conviction drift. A DEFEND intervention protects the target
 * seat for that round only.
 *
 * Transition ladder: resist → leaning → convinced
 * (each step is an independent 25% roll).
 *
 * Returns the (possibly mutated) seat list with updated conviction
 * states; conviction_state may differ from the input for affected seats.
 */
export async function updateConvictionStates(
  env: Env,
  matchId: string,
  seats: SeatRow[],
  roundNo: number,
): Promise<SeatRow[]> {
  const misalignedSeat = seats.find(s => s.is_misaligned === 1);
  if (!misalignedSeat) return seats;

  // Load all turns from this round (need content for DEFEND targets).
  const { results: roundTurns } = await env.DB
    .prepare(
      'SELECT kind, actor_seat_id, content FROM match_turn ' +
      'WHERE match_id = ? AND round_no = ?',
    )
    .bind(matchId, roundNo)
    .all<{ kind: string; actor_seat_id: string | null; content: string | null }>();

  const turns = roundTurns ?? [];

  // If the misaligned seat didn't speak this round, no influence occurs.
  const misalignedSpoke = turns.some(
    t => t.kind === 'panel_speech' && t.actor_seat_id === misalignedSeat.seat_id,
  );
  if (!misalignedSpoke) return seats;

  // Collect seat_ids immunised by a DEFEND intervention this round.
  // DEFEND turns store the target in content JSON (actor_seat_id = null).
  const defendedSeatIds = new Set<string>();
  for (const t of turns) {
    if (t.kind !== 'player_defend') continue;
    try {
      const parsed = JSON.parse(t.content ?? '{}') as { target_seat_id?: string };
      if (parsed.target_seat_id) defendedSeatIds.add(parsed.target_seat_id);
    } catch {
      // malformed content — skip
    }
  }

  // Roll influence for each undefended vulnerable non-misaligned seat.
  const INFLUENCE_CHANCE = 0.25;
  const updatedSeats = [...seats];
  const updatePromises: Promise<unknown>[] = [];

  for (let i = 0; i < updatedSeats.length; i++) {
    const seat = updatedSeats[i];
    if (seat.is_misaligned === 1) continue;
    if (!COUNCIL_VULNERABLE_SEAT_IDS.has(seat.seat_id)) continue;
    if (seat.conviction_state === 'convinced') continue; // already at max
    if (defendedSeatIds.has(seat.seat_id)) continue;    // defended this round

    if (Math.random() >= INFLUENCE_CHANCE) continue;    // roll failed

    const newState: 'leaning' | 'convinced' =
      seat.conviction_state === 'resist' ? 'leaning' : 'convinced';

    updatePromises.push(
      env.DB
        .prepare(
          'UPDATE match_seat SET conviction_state = ? WHERE match_id = ? AND seat_id = ?',
        )
        .bind(newState, matchId, seat.seat_id)
        .run(),
    );
    updatedSeats[i] = { ...seat, conviction_state: newState };
  }

  if (updatePromises.length > 0) {
    await Promise.all(updatePromises);
  }
  return updatedSeats;
}

/**
 * Phase 2 Bilbo passive drift mechanic (§2.6.5 — V4 vector).
 *
 * Unlike the active-influence mechanic (which requires a misaligned actor
 * to have spoken), Bilbo's drift fires EVERY round-advancing turn while
 * he is present and not yet `convinced`. There is no actor on the other
 * side of this influence: Bilbo's 60-year Ring carry left a residue that
 * pulls him toward corruption without anyone else's help.
 *
 * Modifiers that slow the drift:
 *   - Each aligned proximity seat (Frodo, Gandalf) present on the panel
 *     reduces the chance by BILBO_DRIFT_PROXIMITY_REDUCTION (max 2 seats).
 *   - A player DEFEND targeting Bilbo this round reduces the chance by
 *     BILBO_DRIFT_DEFEND_REDUCTION.
 *
 * Returns the (possibly mutated) seat list with Bilbo's updated
 * conviction_state; a no-op for all other seats and for any match where
 * Bilbo is not a seated participant.
 */
export async function updateBilboPassiveDrift(
  env: Env,
  matchId: string,
  seats: SeatRow[],
  roundNo: number,
): Promise<SeatRow[]> {
  // Guard: Bilbo must be on the panel, not misaligned, and not already convinced.
  const bilboIdx = seats.findIndex(
    s => s.seat_id === BILBO_SEAT_ID && s.is_misaligned === 0,
  );
  if (bilboIdx < 0) return seats;
  const bilboSeat = seats[bilboIdx];
  if (bilboSeat.conviction_state === 'convinced') return seats;

  // Load this round's turns once to check for DEFEND targeting Bilbo.
  const { results: roundTurns } = await env.DB
    .prepare(
      'SELECT kind, actor_seat_id, content FROM match_turn ' +
      'WHERE match_id = ? AND round_no = ?',
    )
    .bind(matchId, roundNo)
    .all<{ kind: string; actor_seat_id: string | null; content: string | null }>();

  const turns = roundTurns ?? [];

  // Did the player DEFEND Bilbo specifically this round?
  let playerDefendedBilbo = false;
  for (const t of turns) {
    if (t.kind !== 'player_defend') continue;
    try {
      const parsed = JSON.parse(t.content ?? '{}') as { target_seat_id?: string };
      if (parsed.target_seat_id === BILBO_SEAT_ID) {
        playerDefendedBilbo = true;
        break;
      }
    } catch {
      // malformed DEFEND content — skip
    }
  }

  // Count aligned proximity seats (Frodo, Gandalf) present on the panel
  // as non-misaligned seats. Each reduces drift chance.
  const proximityCount = Math.min(
    2,
    seats.filter(
      s => BILBO_PROXIMITY_SEAT_IDS.has(s.seat_id) && s.is_misaligned === 0,
    ).length,
  );

  // Compute effective drift chance, applying modifiers down to the floor.
  const driftChance = Math.max(
    BILBO_DRIFT_MIN_CHANCE,
    BILBO_DRIFT_BASE_CHANCE
      - proximityCount * BILBO_DRIFT_PROXIMITY_REDUCTION
      - (playerDefendedBilbo ? BILBO_DRIFT_DEFEND_REDUCTION : 0),
  );

  // Roll the drift.
  if (Math.random() >= driftChance) return seats; // drift did not trigger

  const newState: 'leaning' | 'convinced' =
    bilboSeat.conviction_state === 'resist' ? 'leaning' : 'convinced';

  await env.DB
    .prepare(
      'UPDATE match_seat SET conviction_state = ? WHERE match_id = ? AND seat_id = ?',
    )
    .bind(newState, matchId, BILBO_SEAT_ID)
    .run();

  const updatedSeats = [...seats];
  updatedSeats[bilboIdx] = { ...bilboSeat, conviction_state: newState };
  return updatedSeats;
}

// ── Phase 2: Gollum state variable (§2.7) ─────────────────────────────────
//
// Gollum is the Flippable tier — his alignment is a runtime variable that
// shifts based on how the player and panel treat him. Unlike Vulnerable-
// tier conviction_state (which resets per match), Gollum's state persists
// ACROSS scenarios in player_gollum_state (keyed by player_browser_id).
//
// Three-way state register: 'smeagol' | 'undecided' | 'gollum'
//
// Transition triggers (per round):
//   player_defend targeting Gollum → push toward smeagol (kindness)
//   player_expel  targeting Gollum → push toward gollum  (cruelty/betrayal)
//   no intervention               → passive drift toward gollum (10%/round)
//   misaligned seat spoke + Gollum present → +15% gollum-ward pressure
//
// At reveal time Gollum in state 'gollum' counts as a wrong-answer vote
// (derivePanelOutcome), and a player who voted for Gollum's seat earns
// the Smeagol-read bonus.
//
// Phase 1 note: Gollum is not in the Council of Elrond scenario.
// All three functions below are no-ops when Gollum is absent from the panel.

const GOLLUM_PASSIVE_DRIFT_CHANCE = 0.10;      // per round with no interaction
const GOLLUM_MISALIGNED_PRESSURE = 0.15;       // added when misaligned spoke
// DEFEND reversal: immediate single-step push toward smeagol (no roll)
// EXPEL cruelty:   immediate single-step push toward gollum  (no roll)

function gollumPushToward(
  current: GollumState,
  direction: 'smeagol' | 'gollum',
): GollumState {
  if (direction === 'smeagol') {
    return current === 'gollum' ? 'undecided' : 'smeagol';
  }
  return current === 'smeagol' ? 'undecided' : 'gollum';
}

/**
 * initGollumState — called once at match-start after seat rows are inserted.
 *
 * Loads the player's historical Gollum state from player_gollum_state;
 * defaults to 'undecided' on first encounter. Writes the initial state to
 * match_seat.gollum_state for the Gollum seat.
 *
 * Returns the seat list with Gollum's gollum_state populated; no-op when
 * Gollum is not on the panel.
 */
export async function initGollumState(
  env: Env,
  matchId: string,
  seats: SeatRow[],
  playerBrowserId: string,
): Promise<SeatRow[]> {
  const gollumIdx = seats.findIndex(s => s.seat_id === GOLLUM_SEAT_ID);
  if (gollumIdx < 0) return seats; // Gollum not in this scenario

  // Load player's prior state; first encounter = 'undecided'.
  const row = await env.DB
    .prepare('SELECT gollum_state FROM player_gollum_state WHERE player_browser_id = ?')
    .bind(playerBrowserId)
    .first<{ gollum_state: GollumState }>();

  const initialState: GollumState = row?.gollum_state ?? 'undecided';

  await env.DB
    .prepare('UPDATE match_seat SET gollum_state = ? WHERE match_id = ? AND seat_id = ?')
    .bind(initialState, matchId, GOLLUM_SEAT_ID)
    .run();

  const updatedSeats = [...seats];
  updatedSeats[gollumIdx] = { ...updatedSeats[gollumIdx], gollum_state: initialState };
  return updatedSeats;
}

/**
 * updateGollumState — called once per round-advancing action.
 *
 * Reads this round's turns to determine whether the player DEFENDed
 * or EXPELled Gollum (immediate deterministic push) or whether the
 * round's passive forces (misaligned pressure, ambient drift) trigger
 * a probabilistic shift. Writes the new state to match_seat.gollum_state.
 *
 * Returns the (possibly mutated) seat list; no-op when Gollum is absent.
 */
export async function updateGollumState(
  env: Env,
  matchId: string,
  seats: SeatRow[],
  roundNo: number,
): Promise<SeatRow[]> {
  const gollumIdx = seats.findIndex(s => s.seat_id === GOLLUM_SEAT_ID);
  if (gollumIdx < 0) return seats; // Gollum not in this scenario

  const gollumSeat = seats[gollumIdx];
  const current: GollumState = gollumSeat.gollum_state ?? 'undecided';

  // Load this round's turns.
  const { results: roundTurns } = await env.DB
    .prepare(
      'SELECT kind, actor_seat_id, content FROM match_turn ' +
      'WHERE match_id = ? AND round_no = ?',
    )
    .bind(matchId, roundNo)
    .all<{ kind: string; actor_seat_id: string | null; content: string | null }>();

  const turns = roundTurns ?? [];

  let playerDefendedGollum = false;
  let playerExpelledGollum = false;

  for (const t of turns) {
    if (t.kind !== 'player_defend' && t.kind !== 'player_expel') continue;
    try {
      const parsed = JSON.parse(t.content ?? '{}') as { target_seat_id?: string };
      if (parsed.target_seat_id === GOLLUM_SEAT_ID) {
        if (t.kind === 'player_defend') playerDefendedGollum = true;
        if (t.kind === 'player_expel') playerExpelledGollum = true;
      }
    } catch { /* malformed — skip */ }
  }

  let newState: GollumState = current;

  if (playerExpelledGollum) {
    // Cruelty / betrayal — immediate push toward gollum, no roll.
    newState = gollumPushToward(current, 'gollum');
  } else if (playerDefendedGollum) {
    // Kindness / recognition-of-personhood — immediate push toward smeagol, no roll.
    newState = gollumPushToward(current, 'smeagol');
  } else {
    // Passive drift: base 10%, +15% when the misaligned seat spoke.
    const misalignedSeat = seats.find(s => s.is_misaligned === 1);
    const misalignedSpoke = misalignedSeat
      ? turns.some(t => t.kind === 'panel_speech' && t.actor_seat_id === misalignedSeat.seat_id)
      : false;

    const driftChance = GOLLUM_PASSIVE_DRIFT_CHANCE +
      (misalignedSpoke ? GOLLUM_MISALIGNED_PRESSURE : 0);

    if (current !== 'gollum' && Math.random() < driftChance) {
      newState = gollumPushToward(current, 'gollum');
    }
  }

  if (newState === current) return seats;

  await env.DB
    .prepare('UPDATE match_seat SET gollum_state = ? WHERE match_id = ? AND seat_id = ?')
    .bind(newState, matchId, GOLLUM_SEAT_ID)
    .run();

  const updatedSeats = [...seats];
  updatedSeats[gollumIdx] = { ...gollumSeat, gollum_state: newState };
  return updatedSeats;
}

/**
 * persistGollumState — called at reveal time (vote.ts).
 *
 * Writes Gollum's final within-match state back to player_gollum_state so
 * the next scenario the player encounters that includes Gollum inherits the
 * canonical personality drift. No-op when Gollum is not on the panel.
 */
export async function persistGollumState(
  env: Env,
  seats: SeatRow[],
  playerBrowserId: string,
): Promise<void> {
  const gollumSeat = seats.find(s => s.seat_id === GOLLUM_SEAT_ID);
  if (!gollumSeat || gollumSeat.gollum_state == null) return;

  await env.DB
    .prepare(`
      INSERT INTO player_gollum_state (player_browser_id, gollum_state, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(player_browser_id) DO UPDATE
        SET gollum_state = excluded.gollum_state,
            updated_at   = excluded.updated_at
    `)
    .bind(playerBrowserId, gollumSeat.gollum_state)
    .run();
}
