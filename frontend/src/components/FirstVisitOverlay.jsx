import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import config from '../config';
import { readStoredName, writeStoredName } from '../claimName';
import {
  shouldShowFirstVisit,
  writeFirstVisitDone,
} from '../firstVisit';
import { CLAIM_NAME_PLACEHOLDER } from '../claimFormats';
import { submitClaim } from '../submitClaim';
import { useSnapshot } from '../SnapshotContext';
import { usePlate } from './PlateHost';
import './FirstVisitOverlay.css';

const CLAIM_IDLE = 'CLAIM THIS IP';

/**
 * Cold-start gate on the chart: one claim, not a wiki tour.
 * Skip or a successful claim marks the browser done.
 */
export default function FirstVisitOverlay() {
  const { pathname } = useLocation();
  const { setLastClaim, triggerClaimReveal } = useSnapshot();
  const { openError } = usePlate();
  const titleId = useId();
  const inputRef = useRef(null);

  const [open, setOpen] = useState(() =>
    pathname === '/' ? shouldShowFirstVisit(readStoredName()) : false,
  );
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [claimLabel, setClaimLabel] = useState(CLAIM_IDLE);

  const dismiss = useCallback(() => {
    writeFirstVisitDone();
    setOpen(false);
  }, []);

  useEffect(() => {
    if (pathname !== '/') {
      setOpen(false);
      return;
    }
    setOpen(shouldShowFirstVisit(readStoredName()));
  }, [pathname]);

  useEffect(() => {
    if (!open) return undefined;
    document.documentElement.dataset.firstVisit = '1';
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      delete document.documentElement.dataset.firstVisit;
      window.cancelAnimationFrame(id);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, dismiss]);

  function flipLabel(label) {
    setClaimLabel(label);
    window.setTimeout(() => setClaimLabel(CLAIM_IDLE), 1800);
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await submitClaim(name, {
        claimWorkerBaseUrl: config.claimWorkerBaseUrl,
      });
      if (result.ok) {
        setLastClaim({
          name: result.name,
          recordedIp: result.recordedIp,
          colo: result.colo,
          country: result.country,
          region: result.region,
          time_ms: result.time_ms,
        });
        triggerClaimReveal({
          country: result.country || undefined,
          region: result.region || undefined,
          colo: result.colo || undefined,
        });
        writeStoredName(result.name);
        writeFirstVisitDone();
        flipLabel('CLAIMED');
        setOpen(false);
        return;
      }
      if (result.kind === 'empty') {
        flipLabel('need name');
        openError({ title: 'Error', message: result.message });
        return;
      }
      if (result.kind === 'rate') {
        flipLabel('wait');
        openError({ title: 'Rate limited', message: result.message });
        return;
      }
      if (result.kind === 'bad_name') {
        flipLabel('bad name');
        openError({ title: 'Bad name', message: result.message });
        return;
      }
      flipLabel('failed');
      openError({
        title: result.kind === 'network' ? 'Network error' : 'Claim failed',
        message: result.message,
      });
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fv-root" data-testid="first-visit">
      <button
        type="button"
        className="fv-scrim"
        aria-label="Dismiss"
        onClick={dismiss}
      />
      <div
        className="fv-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <p className="fv-brand" aria-hidden="true">
          ACKL<span>▲</span>S
        </p>
        <h1 id={titleId} className="fv-title">
          Make your first claim
        </h1>
        <p className="fv-lede">
          Stake a name on your current IP address and make your mark on the map.
          Hold more unique addresses in a territory than anyone else and it&apos;s
          yours — until someone takes it. Conquer the world, if you can.
        </p>
        <form className="fv-form" onSubmit={onSubmit}>
          <input
            ref={inputRef}
            name="name"
            type="text"
            placeholder={CLAIM_NAME_PLACEHOLDER}
            aria-label="Claim name"
            autoComplete="username"
            maxLength={40}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="fv-claim" disabled={submitting}>
            {claimLabel}
          </button>
        </form>
        <div className="fv-foot">
          <button type="button" className="fv-skip" onClick={dismiss}>
            Explore the chart
          </button>
          <Link className="fv-about" to="/about">
            What is this?
          </Link>
        </div>
      </div>
    </div>
  );
}
