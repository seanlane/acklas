/**
 * Map territory code → holder name for one grain×window scoreboard row list.
 * @param {Array<{ name?: string, territories?: string }>} rows
 * @returns {Map<string, string>}
 */
export function winnerMap(rows) {
  const out = new Map();
  for (const row of rows || []) {
    const name = row?.name;
    if (!name) continue;
    for (const code of String(row.territories || '').split(',')) {
      if (code) out.set(code, name);
    }
  }
  return out;
}

/**
 * Diff two winner maps into flip events (client-side steal feed).
 * @param {Map<string, string>} prev
 * @param {Map<string, string>} next
 * @param {{ time_ms: number, grain: string }} meta
 * @returns {Array<{ kind: 'steal'|'take', id: string, from: string|null, to: string, time_ms: number, grain: string }>}
 */
export function diffWinners(prev, next, meta) {
  const time_ms = Number(meta?.time_ms);
  const grain = meta?.grain;
  if (!Number.isFinite(time_ms) || !grain) return [];
  const events = [];
  for (const [id, to] of next) {
    const from = prev.get(id);
    if (from === to) continue;
    if (from == null) {
      events.push({ kind: 'take', id, from: null, to, time_ms, grain });
    } else {
      events.push({ kind: 'steal', id, from, to, time_ms, grain });
    }
  }
  return events;
}

/**
 * Diff scoreboard row lists for one geo×time.
 * @param {Array} prevRows
 * @param {Array} nextRows
 * @param {{ time_ms: number, grain: string }} meta
 */
export function diffScoreRows(prevRows, nextRows, meta) {
  return diffWinners(winnerMap(prevRows), winnerMap(nextRows), meta);
}
