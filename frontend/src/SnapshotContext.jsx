import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { adaptSnapshot } from './adaptSnapshot';
import { installDevConsole } from './devConsole';
import {
  FLASH_KIND_CLAIM,
  FLASH_KIND_FLIP,
  FLASH_MS,
  FLASH_PULSE,
  sleep,
  withAtlasFlashId,
} from './flashTerritory';
import { startSnapshotPoll } from './snapshotPoll';

const emptyScores = adaptSnapshot({ scores: {}, recents: [] });

const SnapshotContext = createContext({
  scores: emptyScores,
  recents: [],
  events: [],
  schemaVersion: 1,
  dataVersion: 0,
  generatedAtMs: 0,
  lastSuccessAt: 0,
  error: null,
  lastClaim: null,
  setLastClaim: () => {},
  /** @type {null | { country?: string, region?: string, colo?: string }} */
  flashIds: null,
  /** @type {'claim'|'flip'} */
  flashKind: FLASH_KIND_CLAIM,
  /** @type {null | { country?: string, region?: string, colo?: string }} */
  claimReveal: null,
  triggerFlash: () => {},
  triggerClaimReveal: () => {},
  clearClaimReveal: () => {},
});

export function SnapshotProvider({ children }) {
  const [scores, setScores] = useState(emptyScores);
  const [lastSuccessAt, setLastSuccessAt] = useState(0);
  const [error, setError] = useState(null);
  const [lastClaim, setLastClaim] = useState(null);
  const [flashIds, setFlashIds] = useState(null);
  const [flashKind, setFlashKind] = useState(FLASH_KIND_CLAIM);
  const [claimReveal, setClaimReveal] = useState(null);
  const flashGenRef = useRef(0);
  const revealTimerRef = useRef(null);

  useEffect(() => {
    return startSnapshotPoll({
      onSuccess: (adapted) => {
        setScores(adapted);
        setLastSuccessAt(Date.now());
        setError(null);
      },
    });
  }, []);

  useEffect(
    () => () => {
      flashGenRef.current += 1;
      if (revealTimerRef.current != null) window.clearTimeout(revealTimerRef.current);
    },
    [],
  );

  /**
   * Radar pulse: flash on/off a few times then clear.
   * `ids` values may be a single territory id or an array (flip flash, ≤5).
   * @param {null | Record<string, string | string[]>} ids
   * @param {{ reducedMotion?: boolean, kind?: 'claim'|'flip' }} [opts]
   */
  const triggerFlash = useCallback((ids, opts = {}) => {
    if (!ids || typeof ids !== 'object') return;
    const gen = ++flashGenRef.current;
    const reduced = Boolean(opts.reducedMotion);
    const kind = opts.kind === FLASH_KIND_FLIP ? FLASH_KIND_FLIP : FLASH_KIND_CLAIM;
    const flash = kind === FLASH_KIND_CLAIM ? withAtlasFlashId(ids) : ids;
    setFlashKind(kind);
    (async () => {
      if (reduced) {
        // Soft outline: one hold, no strobe.
        setFlashIds(flash);
        await sleep(Math.min(FLASH_MS, 1500));
        if (flashGenRef.current === gen) setFlashIds(null);
        return;
      }
      for (const step of FLASH_PULSE) {
        if (flashGenRef.current !== gen) return;
        setFlashIds(step.on ? flash : null);
        await sleep(step.ms);
      }
      if (flashGenRef.current === gen) setFlashIds(null);
    })();
  }, []);

  const clearClaimReveal = useCallback(() => {
    if (revealTimerRef.current != null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    setClaimReveal(null);
  }, []);

  /**
   * Chart fly-to + pulse. Pending until ClaimRevealController finishes (or safety timeout).
   */
  const triggerClaimReveal = useCallback(
    (ids) => {
      if (!ids || typeof ids !== 'object') return;
      setClaimReveal(ids);
      if (revealTimerRef.current != null) window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = window.setTimeout(() => {
        setClaimReveal(null);
        revealTimerRef.current = null;
      }, FLASH_MS + 8000);
    },
    [],
  );

  useEffect(() => {
    // Local Vite + staging Pages builds (not production).
    const allow =
      import.meta.env.DEV || import.meta.env.MODE === 'staging';
    if (!allow) return undefined;
    return installDevConsole({ triggerFlash, triggerClaimReveal });
  }, [triggerFlash, triggerClaimReveal]);

  const value = useMemo(
    () => ({
      scores,
      recents: scores.recents ?? [],
      events: scores.events ?? [],
      schemaVersion: scores.schemaVersion ?? 1,
      dataVersion: scores.dataVersion ?? 0,
      generatedAtMs: scores.dataVersion ?? 0,
      lastSuccessAt,
      error,
      lastClaim,
      setLastClaim,
      flashIds,
      flashKind,
      claimReveal,
      triggerFlash,
      triggerClaimReveal,
      clearClaimReveal,
    }),
    [
      scores,
      lastSuccessAt,
      error,
      lastClaim,
      flashIds,
      flashKind,
      claimReveal,
      triggerFlash,
      triggerClaimReveal,
      clearClaimReveal,
    ],
  );

  return (
    <SnapshotContext.Provider value={value}>{children}</SnapshotContext.Provider>
  );
}

export function useSnapshot() {
  return useContext(SnapshotContext);
}
