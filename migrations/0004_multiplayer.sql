-- migrations/0004_multiplayer.sql
-- Sauron's Arena — multiplayer room codes + weblab feature flags.
--
-- Adds:
--   room_code column to match (nullable; generated at match creation)
--   weblab_features table (simple kill-switch-style feature flags)
--
-- Owned by arena-ui-worker + arena-game-worker jointly.

-- Add room_code to match table.
ALTER TABLE match ADD COLUMN room_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_match_room_code
  ON match(room_code) WHERE room_code IS NOT NULL;

-- Weblab feature-flag table.
-- Simple variant: no ramp, no entity grants (saurons-arena has no auth).
-- Just enabled (0/1) + kill_switch override.
CREATE TABLE IF NOT EXISTS weblab_features (
  feature_key TEXT PRIMARY KEY,
  enabled     INTEGER NOT NULL DEFAULT 0,
  kill_switch INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- arena-multiplayer: off by default.
-- Enable via: UPDATE weblab_features SET enabled = 1 WHERE feature_key = 'arena-multiplayer';
-- Kill via:   UPDATE weblab_features SET kill_switch = 1 WHERE feature_key = 'arena-multiplayer';
INSERT OR IGNORE INTO weblab_features (feature_key, enabled)
  VALUES ('arena-multiplayer', 0);
