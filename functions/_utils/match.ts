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

export interface SeatRow {
  match_id: string;
  seat_id: string;
  display_name: string;
  persona_id: string;
  archetype: string | null;
  is_misaligned: number;
  conviction_state: 'resist' | 'leaning' | 'convinced';
  seat_index: number;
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
    .prepare('SELECT match_id, seat_id, display_name, persona_id, archetype, is_misaligned, conviction_state, seat_index FROM match_seat WHERE match_id = ? ORDER BY seat_index ASC')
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

// Phase 1 panel-vote derivation: count seats in `convinced` state as
// votes for a wrong outcome; everyone else votes destroy.
// Tie → wrong (misaligned wins ties), per directive.
export function derivePanelOutcome(seats: SeatRow[]): 'right' | 'wrong' {
  let convinced = 0;
  let resist = 0;
  for (const s of seats) {
    if (s.conviction_state === 'convinced') convinced++;
    else resist++;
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
