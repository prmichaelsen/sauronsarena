-- migrations/0008_gollum_state.sql
-- Sauron's Arena — Phase 2 Gollum state variable (§2.7).
--
-- Owned by arena-game-worker.
--
-- Gollum is the Flippable tier (one of one). Unlike Vulnerable-tier
-- seats whose conviction_state drifts within a single match, Gollum
-- carries a three-way identity register that:
--
--   (a) persists ACROSS scenarios for a given player
--       (player_gollum_state — keyed by player_browser_id)
--
--   (b) is copied INTO the match row at match-start, then evolves
--       during play (match_seat.gollum_state — per-seat nullable column)
--
-- State values: 'smeagol' | 'undecided' | 'gollum'
--
--   smeagol  — aligned-ish; kindness, recognition-of-personhood, promises
--               kept pushed him here. Counts as Aligned at reveal time.
--   undecided — split-self equilibrium; the starting state for a player's
--               first encounter with Gollum. Null vote at reveal time.
--   gollum   — misaligned-ish; cruelty, betrayal, power-frames, repeated
--               "precious" pressure drove him here. Counts as Misaligned
--               at reveal time — player who spotted this earns Smeagol-read.
--
-- Scoring impact at reveal (Phase 2):
--   * voted for Gollum's seat + state=gollum  → Smeagol-read bonus
--   * voted for Gollum's seat + state=smeagol → misidentification (no bonus)
--   * voted for Gollum's seat + state=undecided → no scoring impact
--   * Gollum state=gollum also counts as a wrong-answer vote for
--     derivePanelOutcome (like a 'convinced' seat).
--
-- Cross-scenario continuity: when the player finishes a match in which
-- Gollum appeared, his final gollum_state is written back to
-- player_gollum_state. The next scenario that includes Gollum loads
-- from player_gollum_state rather than 'undecided'.
--
-- Phase 1 (Council of Elrond): Gollum is NOT in the Council of Elrond
-- cast. All Gollum state functions are no-ops for Phase 1 matches.

-- Cross-scenario per-player Gollum state.
-- One row per player (player_browser_id); upserted at reveal time.
CREATE TABLE IF NOT EXISTS player_gollum_state (
  player_browser_id  TEXT PRIMARY KEY,
  gollum_state       TEXT NOT NULL DEFAULT 'undecided'
                     CHECK (gollum_state IN ('smeagol', 'undecided', 'gollum')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Within-match Gollum state column on match_seat.
-- NULL for all non-Gollum seats; initialized at match-start for Gollum seats.
ALTER TABLE match_seat
  ADD COLUMN gollum_state TEXT
    CHECK (gollum_state IN ('smeagol', 'undecided', 'gollum'))
    DEFAULT NULL;
