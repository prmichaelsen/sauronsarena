-- migrations/0005_weblab_tiers.sql
-- Sauron's Arena — Tier 2 (real-time SSE) and Tier 3 (collaborative) weblab rows.
--
-- T1 = spectator polling (already seeded in 0004)
-- T2 = real-time SSE long-poll for spectators
-- T3 = collaborative mode (all room members can act)

INSERT OR IGNORE INTO weblab_features (feature_key, enabled)
  VALUES ('arena-realtime', 0);

INSERT OR IGNORE INTO weblab_features (feature_key, enabled)
  VALUES ('arena-collaborative', 0);
