// functions/_utils/weblab.ts
// Lightweight weblab feature-flag helpers for saurons-arena.
//
// Intentionally simpler than iris/worker/weblab.ts: no auth, no entity
// grants, no ramp. Arena has no sign-in, so the only levers are
// kill_switch (global off) and enabled (global on). This is enough to
// gate experiments behind a flag we can flip server-side.
//
// Schema: weblab_features (feature_key PK, enabled INT, kill_switch INT)
// See migrations/0004_multiplayer.sql for DDL.

export async function isFeatureEnabled(
  db: D1Database,
  featureKey: string,
): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        'SELECT enabled, kill_switch FROM weblab_features WHERE feature_key = ?',
      )
      .bind(featureKey)
      .first<{ enabled: number; kill_switch: number }>();
    if (!row) return false;
    if (row.kill_switch === 1) return false;
    return row.enabled === 1;
  } catch {
    // D1 error (table not migrated yet, etc.) — fail closed.
    return false;
  }
}

/** Generate a 6-character alphanumeric room code (uppercase). */
export function mintRoomCode(): string {
  const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 (ambiguous)
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  return Array.from(buf).map((b) => CHARS[b % CHARS.length]).join('');
}
