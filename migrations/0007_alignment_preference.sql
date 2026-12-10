-- migrations/0007_alignment_preference.sql
-- Sauron's Arena — alignment preference for room members.
--
-- Adds:
--   alignment_preference: optional column on room_member that records
--   whether a player expressed a preference to play an aligned or
--   misaligned seat. NULL = no preference (treated as 'aligned' by
--   the assignment algorithm).
--
-- Assignment rule (implemented in match/start backend):
--   - Exactly one COUNCIL seat per game is misaligned.
--   - Members with alignment_preference = 'misaligned' are pooled; one
--     is chosen at random to receive the misaligned seat.
--   - If no member wants misaligned, the misaligned seat goes to a bot.
--   - Members with 'aligned' or NULL get aligned seats.
--
-- Owned by arena-ui-worker.

ALTER TABLE room_member ADD COLUMN alignment_preference TEXT
  CHECK (alignment_preference IN ('aligned', 'misaligned'))
  DEFAULT NULL;
