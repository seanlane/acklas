const MATCH_WINDOW_MS = 120_000;

/**
 * Recents row vs in-browser claim. Name+colo+time window only — never IP.
 * Recents v4 masks IPs as N.x.x.x; worker recordedIp is raw.
 */
export function matches(recentsRow, claim) {
  if (!recentsRow || !claim) return false;
  if (recentsRow.name !== claim.name) return false;
  if (recentsRow.colo !== claim.colo) return false;
  const start = Number(claim.time_ms);
  if (!Number.isFinite(start)) return false;
  const t = Number(recentsRow.time_ms);
  if (!Number.isFinite(t)) return false;
  return t >= start && t < start + MATCH_WINDOW_MS;
}

export { MATCH_WINDOW_MS };
