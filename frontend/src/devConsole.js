import {
  clearFlightPathPreview,
  setFlightPathPreview,
} from './flightPathsPreview';

/**
 * Chart helpers on `window.__acklas` (dev + staging builds).
 *
 * @param {{
 *   triggerFlash: (ids: Record<string, string|string[]>, opts?: object) => void,
 *   triggerClaimReveal: (ids: Record<string, string>) => void,
 * }} api
 * @returns {() => void} cleanup
 */
export function installDevConsole({ triggerFlash, triggerClaimReveal }) {
  if (typeof window === 'undefined') return () => {};

  const normalizeIds = (idOrIds, grain) => {
    if (idOrIds != null && typeof idOrIds === 'object' && !Array.isArray(idOrIds)) {
      return idOrIds;
    }
    return { [grain]: idOrIds };
  };

  const consoleApi = {
    help() {
      // eslint-disable-next-line no-console
      console.log(
        `[acklas] helpers
  __acklas.flashClaim(id|ids|{grain:id}, grain='colo')  // amber claim radar
  __acklas.flashFlip(id|ids|{grain:id}, grain='colo')   // muted red flip pulse
  __acklas.claimReveal({ colo, region?, country? })     // fly-to + claim flash
  __acklas.flightPath(spec|specs)  // preview arc(s); live Routes is deferred
  __acklas.clearFlightPaths()
Examples:
  __acklas.flashFlip('DFW')
  __acklas.flashClaim({ colo: 'SLC' })
  __acklas.claimReveal({ colo: 'SLC', region: 'US-UT', country: 'US' })
  __acklas.flightPath({ region: 'US-TX', colo: 'DFW' })
  __acklas.flightPath({ country: 'US', colo: 'SJC' })
  __acklas.flightPath({ lat: 30.27, lon: -97.74, colo: 'DFW' })  // CF-style coords
  __acklas.flightPath([{ region: 'US-CA', colo: 'SJC' }, { region: 'US-NY', colo: 'EWR' }])
  __acklas.clearFlightPaths()`,
      );
    },
    flashClaim(idOrIds, grain = 'colo') {
      triggerFlash(normalizeIds(idOrIds, grain), { kind: 'claim' });
    },
    flashFlip(idOrIds, grain = 'colo') {
      triggerFlash(normalizeIds(idOrIds, grain), { kind: 'flip' });
    },
    claimReveal(ids) {
      triggerClaimReveal(ids);
    },
    /**
     * Preview claim→colo arcs without enabling live Routes.
     * Spec: `{ region|country, colo }` or `{ lat, lon|lng, colo }` (+ optional name).
     * @param {import('./flightPathsPreview').FlightPathPreviewSpec | import('./flightPathsPreview').FlightPathPreviewSpec[]} spec
     */
    flightPath(spec) {
      setFlightPathPreview(spec);
      // eslint-disable-next-line no-console
      console.info('[acklas] flightPath preview set — __acklas.clearFlightPaths() to clear');
    },
    clearFlightPaths() {
      clearFlightPathPreview();
    },
  };

  window.__acklas = consoleApi;
  // eslint-disable-next-line no-console
  console.info('[acklas] window.__acklas — __acklas.help()');

  return () => {
    if (window.__acklas === consoleApi) delete window.__acklas;
    clearFlightPathPreview();
  };
}
