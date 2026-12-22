import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useSnapshot } from '../SnapshotContext';
import { DEFAULT_TIME, normalizeTime } from '../viewState';
import FactionMark from './FactionMark';
import { usePlate, usePlateSlot } from './PlateHost';
import './ClaimReceipt.css';

function viewTime() {
  try {
    const sp = new URLSearchParams(window.location.search);
    if (sp.has('time')) return normalizeTime(sp.get('time'));
  } catch {
    // no window / bad search
  }
  return DEFAULT_TIME;
}

function territoryLink(id, time) {
  const qs = new URLSearchParams({ id, time });
  return `/territory?${qs}`;
}

function geoLabel(claim) {
  return claim.region || claim.country || '—';
}

export default function ClaimReceipt() {
  const snapshot = useSnapshot() || {};
  const { lastClaim } = snapshot;
  const { plate, openReceipt } = usePlate();
  const openedFor = useRef(null);
  const slot = usePlateSlot(plate?.kind === 'receipt');

  useEffect(() => {
    if (!lastClaim) return undefined;
    if (openedFor.current === lastClaim) return undefined;
    openedFor.current = lastClaim;
    openReceipt(lastClaim);
    return undefined;
  }, [lastClaim, openReceipt]);

  const claim = plate?.kind === 'receipt' ? plate.payload : null;

  if (plate?.kind !== 'receipt' || !claim || !slot) return null;

  const time = viewTime();

  const body = (
    <div className="receipt" role="status" aria-live="polite">
      <div className="receipt-hd">
        <div className="receipt-code">
          Claimed
          <small className="receipt-name">
            <FactionMark name={claim.name} size="sm" />
            {claim.name}
          </small>
        </div>
        <div>
          <span className="receipt-ok">●</span> accepted
        </div>
      </div>
      <div className="receipt-kv">
        <div>
          <span className="l">Your IP</span>
          <span className="v">{claim.recordedIp}</span>
        </div>
        <div>
          <span className="l">Answered at</span>
          <span className="v">{claim.colo}</span>
        </div>
        <div>
          <span className="l">IP geo</span>
          <span className="v">{geoLabel(claim)}</span>
        </div>
      </div>
      <div className="receipt-scored">
        <span className="l">Scored on</span>
        {claim.country ? (
          <Link to={territoryLink(claim.country, time)}>{claim.country}</Link>
        ) : null}
        {claim.country && claim.region ? ' · ' : null}
        {claim.region ? (
          <Link to={territoryLink(claim.region, time)}>{claim.region}</Link>
        ) : null}
        {(claim.country || claim.region) && claim.colo ? ' · ' : null}
        {claim.colo ? <Link to={territoryLink(claim.colo, time)}>{claim.colo}</Link> : null}
      </div>
      <div className="receipt-wait">
        <span className="receipt-ok">● received</span>
      </div>
    </div>
  );

  return createPortal(body, slot);
}
