/**
 * POST-shaped GET claim against the claim worker.
 * @param {string} rawName
 * @param {{ claimWorkerBaseUrl: string, fetch?: typeof fetch }} opts
 * @returns {Promise<
 *   | { ok: true, name: string, recordedIp: string, colo?: string, country?: string, region?: string, time_ms: number }
 *   | { ok: false, kind: 'empty' | 'rate' | 'bad_name' | 'http' | 'network', status?: number, message: string }
 * >}
 */
export async function submitClaim(rawName, opts) {
  const name = String(rawName || '').trim();
  if (name === '') {
    return { ok: false, kind: 'empty', message: 'Enter a name first.' };
  }

  const fetchFn = opts.fetch || globalThis.fetch;
  try {
    const response = await fetchFn(
      `${opts.claimWorkerBaseUrl}/claim?name=${encodeURIComponent(name)}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
    );

    if (response.ok) {
      const data = await response.json();
      const parsed = Number(data.time_ms);
      const time_ms = Number.isFinite(parsed) ? parsed : Date.now();
      return {
        ok: true,
        name,
        recordedIp: data.recordedIp,
        colo: data.colo,
        country: data.country,
        region: data.region,
        time_ms,
      };
    }
    if (response.status === 429) {
      return {
        ok: false,
        kind: 'rate',
        status: 429,
        message: 'Too many claims — try again in a moment.',
      };
    }
    if (response.status === 400) {
      return {
        ok: false,
        kind: 'bad_name',
        status: 400,
        message: 'That name was rejected.',
      };
    }
    return {
      ok: false,
      kind: 'http',
      status: response.status,
      message: `The claim worker returned ${response.status}.`,
    };
  } catch {
    return {
      ok: false,
      kind: 'network',
      message: 'Claim did not send. Check your connection and try again.',
    };
  }
}
