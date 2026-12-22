import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router-dom';

const noop = () => {};

const defaultPlateApi = {
  openPlace: noop,
  openReceipt: noop,
  openError: noop,
  close: noop,
  plate: null,
};

const PlateContext = createContext(defaultPlateApi);

export function usePlate() {
  return useContext(PlateContext);
}

export function PlateProvider({ children }) {
  const [plate, setPlate] = useState(null);
  const location = useLocation();

  /**
   * @param {object} feature clicked GeoJSON feature
   * @param {'country'|'region'|'colo'} [grain] active map grain; region and colo features also
   *   carry a `country` property, so the plate cannot infer this from the feature alone
   */
  const openPlace = useCallback((feature, grain) => {
    setPlate({ kind: 'place', payload: feature, grain });
  }, []);

  const openReceipt = useCallback((payload) => {
    setPlate({ kind: 'receipt', payload });
  }, []);

  /** Claim / curl failures — same plate chrome as the receipt. */
  const openError = useCallback((payload) => {
    setPlate({ kind: 'error', payload });
  }, []);

  const close = useCallback(() => {
    setPlate(null);
  }, []);

  // PlacePlate only mounts on the chart; chrome lives in Layout. Clear when the route
  // path changes so we don't leave an empty dialog on About / entity pages. Skip the
  // initial mount (would race ClaimReceipt's openReceipt). Ignore search-param churn.
  const pathRef = useRef(location.pathname);
  useEffect(() => {
    if (pathRef.current === location.pathname) return;
    pathRef.current = location.pathname;
    setPlate(null);
  }, [location.pathname]);

  const value = useMemo(
    () => ({ openPlace, openReceipt, openError, close, plate }),
    [openPlace, openReceipt, openError, close, plate],
  );

  return <PlateContext.Provider value={value}>{children}</PlateContext.Provider>;
}

/**
 * Resolve the #plate-slot portal target. PlateHost creates it in the same commit
 * that opens a plate, so it can only be read after that commit — looking it up
 * during render yields null and leaves the plate empty.
 * @param {boolean} active whether this body owns the plate right now
 */
export function usePlateSlot(active) {
  const [slot, setSlot] = useState(null);

  useLayoutEffect(() => {
    setSlot(active ? document.getElementById('plate-slot') : null);
  }, [active]);

  return slot;
}

/** Fixed chrome + #plate-slot portal target. Bodies mount elsewhere. */
export default function PlateHost() {
  const { plate, close } = usePlate();

  useEffect(() => {
    if (!plate) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [plate, close]);

  if (!plate) return null;

  return (
    <div
      className="plate"
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        right: 12,
        bottom: 12,
        width: 280,
        zIndex: 1000,
        background: 'var(--paper)',
        border: '1px solid var(--rule)',
        boxSizing: 'border-box',
      }}
    >
      <button
        type="button"
        aria-label="Close"
        onClick={close}
        style={{
          position: 'absolute',
          top: 4,
          right: 6,
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          font: 'inherit',
        }}
      >
        ×
      </button>
      <div id="plate-slot" style={{ minHeight: 48, padding: '10px 28px 10px 10px' }}>
        {/* PlacePlate / ClaimReceipt / ClaimErrorPlate portal here */}
      </div>
    </div>
  );
}
