import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { usePlate, usePlateSlot } from './PlateHost';
import './ClaimErrorPlate.css';

const AUTO_CLOSE_MS = 6000;

/**
 * Error plate in the same shell as the claim receipt.
 * Payload: { title?: string, message: string, detail?: string }
 */
export default function ClaimErrorPlate() {
  const { plate, close } = usePlate();
  const active = plate?.kind === 'error';
  const slot = usePlateSlot(active);
  const payload = active ? plate.payload : null;

  useEffect(() => {
    if (!active) return undefined;
    const id = window.setTimeout(close, AUTO_CLOSE_MS);
    return () => window.clearTimeout(id);
  }, [active, payload, close]);

  if (!active || !payload || !slot) return null;

  const title = payload.title || 'Error';
  const body = (
    <div className="claim-error" role="alert" aria-live="assertive">
      <div className="claim-error-hd">
        <div className="claim-error-code">
          {title}
          {payload.message ? <small>{payload.message}</small> : null}
        </div>
        <div>
          <span className="claim-error-badge">●</span> failed
        </div>
      </div>
      {payload.detail ? (
        <pre className="claim-error-detail">{payload.detail}</pre>
      ) : null}
    </div>
  );

  return createPortal(body, slot);
}
