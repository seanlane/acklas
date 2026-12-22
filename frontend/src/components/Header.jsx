import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import config from '../config';
import { useSnapshot } from '../SnapshotContext';
import { SNAPSHOT_STALE_MS, secondsUntilNextPoll } from '../snapshotPoll';
import {
  CLAIM_NAME_CHANGED,
  readStoredName,
  writeStoredName,
} from '../claimName';
import { writeFirstVisitDone } from '../firstVisit';
import { CLAIM_NAME_PLACEHOLDER, claimPathUrl } from '../claimFormats';
import { submitClaim } from '../submitClaim';
import { usePlate } from './PlateHost';
import './Header.css';

export const CLAIM_IDLE_LABEL = 'CLAIM THIS IP';
const LABEL_MS = 1800;

function ClipboardIcon() {
  return (
    <svg
      className="cmd-curl-icon"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M5.5 1A1.5 1.5 0 0 0 4 2.5V3H3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1v-.5A1.5 1.5 0 0 0 8.5 1h-3zM5 2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5V3H5v-.5zM3 5h8v8H3V5z"
      />
    </svg>
  );
}

/**
 * Curl string for the active claim-worker origin (`VITE_CLAIM_WORKER_BASE_URL`).
 * Path form `/claim/<name>` is canonical; `?name=` remains a legacy alias.
 * Empty → placeholder for the sheet preview only — copy is gated on a real name.
 */
export function curlCommand(name) {
  const host = (config.claimWorkerBaseUrl || 'https://acklas.com').replace(/\/+$/, '');
  const n = String(name || '').trim() || CLAIM_NAME_PLACEHOLDER;
  return `curl "${claimPathUrl(host, n)}"`;
}

function formatSnapshotZ(ms) {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}Z`;
}

function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

const Header = () => {
  const location = useLocation();
  const { generatedAtMs, lastSuccessAt, setLastClaim, triggerClaimReveal } =
    useSnapshot();
  const { openError } = usePlate();

  /* Only the visitor's saved name — never the /faction?name= profile being viewed. */
  const [claimValue, setClaimValue] = useState(() => readStoredName());
  const [submitting, setSubmitting] = useState(false);
  const [claimLabel, setClaimLabel] = useState(CLAIM_IDLE_LABEL);
  const [curlLabel, setCurlLabel] = useState('curl');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const onName = (event) => {
      const next =
        typeof event?.detail === 'string' ? event.detail : readStoredName();
      setClaimValue(next);
    };
    window.addEventListener(CLAIM_NAME_CHANGED, onName);
    return () => window.removeEventListener(CLAIM_NAME_CHANGED, onName);
  }, []);

  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    // Sub-second tick so bucket boundaries (and T−00) aren't skipped when a
    // poll success lands on the same wall-clock second as the UI interval.
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!sheetOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen]);

  const labelTimersRef = useRef([]);
  const scheduleLabelReset = useCallback((fn) => {
    const id = window.setTimeout(fn, LABEL_MS);
    labelTimersRef.current.push(id);
  }, []);
  useEffect(
    () => () => {
      labelTimersRef.current.forEach((id) => window.clearTimeout(id));
      labelTimersRef.current = [];
    },
    [],
  );

  const flipClaim = useCallback((label) => {
    setClaimLabel(label);
    scheduleLabelReset(() => setClaimLabel(CLAIM_IDLE_LABEL));
  }, [scheduleLabelReset]);

  const handleClaimSubmit = async (event) => {
    if (event) event.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    try {
      const result = await submitClaim(claimValue, {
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
        flipClaim('CLAIMED');
        return;
      }
      if (result.kind === 'empty') {
        flipClaim('need name');
        openError({ title: 'Error', message: result.message });
        return;
      }
      if (result.kind === 'rate') {
        flipClaim('wait');
        openError({ title: 'Rate limited', message: result.message });
        return;
      }
      if (result.kind === 'bad_name') {
        flipClaim('bad name');
        openError({ title: 'Bad name', message: result.message });
        return;
      }
      flipClaim('failed');
      openError({
        title: result.kind === 'network' ? 'Network error' : 'Claim failed',
        message: result.message,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCurl = async () => {
    const trimmed = String(claimValue || '').trim();
    if (!trimmed) {
      setCurlLabel('need name');
      openError({ title: 'Error', message: 'Enter a name first.' });
      scheduleLabelReset(() => setCurlLabel('curl'));
      return;
    }
    const text = curlCommand(trimmed);
    try {
      await navigator.clipboard.writeText(text);
      setCurlLabel('copied');
      scheduleLabelReset(() => setCurlLabel('curl'));
    } catch {
      setCurlLabel('select');
      openError({
        title: 'Copy failed',
        message: 'Clipboard blocked — select the command below.',
        detail: text,
      });
      scheduleLabelReset(() => setCurlLabel('curl'));
    }
  };

  const search = location.search;
  const chartTo = { pathname: '/', search };
  const aboutTo = { pathname: '/about', search };
  const curlText = curlCommand(claimValue);

  const stamp = useMemo(() => {
    if (!generatedAtMs) {
      return { kind: 'empty' };
    }
    const age = now - generatedAtMs;
    const fresh = age < SNAPSHOT_STALE_MS;
    return {
      kind: 'live',
      fresh,
      clock: formatSnapshotZ(generatedAtMs),
      countdown: secondsUntilNextPoll(lastSuccessAt, now),
    };
  }, [generatedAtMs, lastSuccessAt, now]);

  return (
    <header className="mc-hdr">
      <Link className="wm" to={chartTo} aria-label="ACKLAS home">
        ACKL<span aria-hidden="true">▲</span>S
      </Link>
      <nav className="nav">
        <Link to={chartTo} aria-current={location.pathname === '/' ? 'page' : undefined}>
          CHART
        </Link>
        <Link
          to={aboutTo}
          aria-current={location.pathname === '/about' ? 'page' : undefined}
        >
          ABOUT
        </Link>
      </nav>
      <form className="cmd" onSubmit={handleClaimSubmit}>
        <input
          name="name"
          type="text"
          placeholder={CLAIM_NAME_PLACEHOLDER}
          aria-label="Claim name"
          autoComplete="username"
          maxLength={40}
          value={claimValue}
          onChange={(event) => setClaimValue(event.target.value)}
        />
        <button type="submit" className="cmd-claim" disabled={submitting}>
          {claimLabel}
        </button>
        <button
          type="button"
          className="cmd-curl"
          onClick={handleCopyCurl}
          aria-label={curlLabel === 'curl' ? 'curl' : curlLabel}
        >
          <span>{curlLabel}</span>
          <ClipboardIcon />
        </button>
      </form>
      <div className="stamp" data-testid="stamp">
        {stamp.kind === 'empty' ? (
          <span className="muted lbl">last snapshot —</span>
        ) : (
          <>
            <span className="stamp-clock">
              <span className="lbl">last snapshot</span>
              <b>{stamp.clock}</b>
            </span>
            <span
              className="stamp-sync"
              title={
                stamp.fresh
                  ? 'Polling snapshot CDN'
                  : 'Snapshot older than expected — still polling'
              }
            >
              <span className={stamp.fresh ? 'ok' : 'hot'} aria-hidden="true">
                ●
              </span>
              <span>
                <span className="lbl">sync </span>
                {stamp.fresh ? (
                  <>
                    T−<b>{String(stamp.countdown).padStart(2, '0')}</b>s
                  </>
                ) : (
                  <b>lag</b>
                )}
              </span>
            </span>
          </>
        )}
      </div>
      <button
        className="menu"
        type="button"
        aria-expanded={sheetOpen}
        aria-controls="claim-sheet"
        onClick={() => setSheetOpen((open) => !open)}
      >
        CLAIM ▾
      </button>
      {sheetOpen ? (
        <button
          className="claim-sheet-backdrop"
          type="button"
          aria-label="Dismiss claim sheet"
          onClick={() => setSheetOpen(false)}
        />
      ) : null}
      <div id="claim-sheet" className="claim-sheet" hidden={!sheetOpen}>
        <input
          type="text"
          placeholder={CLAIM_NAME_PLACEHOLDER}
          aria-label="Claim name (sheet)"
          autoComplete="username"
          maxLength={40}
          value={claimValue}
          onChange={(event) => setClaimValue(event.target.value)}
        />
        <button
          type="button"
          className="cmd-claim"
          disabled={submitting}
          onClick={handleClaimSubmit}
        >
          {claimLabel}
        </button>
        <code>{curlText}</code>
        <button
          type="button"
          className="cmd-curl"
          onClick={handleCopyCurl}
          aria-label={curlLabel === 'curl' ? 'curl' : curlLabel}
        >
          <span>{curlLabel}</span>
          <ClipboardIcon />
        </button>
      </div>
    </header>
  );
};

export default Header;
