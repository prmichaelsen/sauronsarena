-- migrations/0006_room_members.sql
-- Sauron's Arena — room member presence table.
--
-- Adds:
--   room_member: session-scoped nickname registration for waiting rooms.
--   Each session that joins a room upserts their nickname here.
--   Used to populate the waiting-room member list.
--   No auth required — room_code is the access control.
--
-- Owned by arena-ui-worker.

CREATE TABLE IF NOT EXISTS room_member (
  room_code  TEXT NOT NULL,
  session_id TEXT NOT NULL,
  nickname   TEXT NOT NULL DEFAULT '',
  joined_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (room_code, session_id)
);

-- Index for fast lookup by room_code (member list polling).
CREATE INDEX IF NOT EXISTS idx_room_member_code
  ON room_member(room_code, joined_at ASC);
