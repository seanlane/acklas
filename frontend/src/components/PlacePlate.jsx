import React from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { normalizeTimeFilter } from '../viewState';
import FactionMark from './FactionMark';
import { usePlate, usePlateSlot } from './PlateHost';

/**
 * The clicked territory's code. The grain has to come from the click site: region and colo features
 * both carry `country`, and the colo asset's `region` is a continent name rather than a code, so
 * property order alone resolves every non-country click to the wrong entity. Callers outside the map
 * pass no grain and keep the old order.
 */
function territoryCode(props = {}, grain) {
  if (grain) return props[grain] || '';
  return props.country || props.region || props.colo || '';
}

function primaryName(props = {}) {
  return props.primary_name || props.name || '';
}

function PlacePlateBody({ feature, grain, time }) {
  const props = feature?.properties || {};
  const code = territoryCode(props, grain);
  const name = primaryName(props) || code;
  const claimant = props.claimant;
  const territoryHref = code
    ? `/territory?${new URLSearchParams({ id: code, time })}`
    : null;

  return (
    <div data-testid="place-plate-body">
      <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 2 }}>{code}</div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>
        {territoryHref ? (
          <Link to={territoryHref} data-testid="place-territory-link">
            {name}
          </Link>
        ) : (
          name
        )}
      </div>
      <div
        style={{
          fontSize: 14,
          fontWeight: claimant ? 600 : 400,
          display: 'flex',
          alignItems: 'center',
        }}
      >
        {claimant ? (
          <>
            <FactionMark name={claimant} size="lg" />
            <Link to={`/faction?${new URLSearchParams({ name: claimant, time })}`}>
              {claimant}
            </Link>
          </>
        ) : (
          <span>unclaimed</span>
        )}
      </div>
    </div>
  );
}

/**
 * Chart place plate: code + linked name + holder|unclaimed. Portals into #plate-slot.
 */
export default function PlacePlate() {
  const { plate } = usePlate();
  const [searchParams] = useSearchParams();
  const time = normalizeTimeFilter(searchParams.get('time'));
  const isPlace = plate?.kind === 'place';
  const slot = usePlateSlot(isPlace);

  if (!isPlace || !slot) return null;

  return createPortal(
    <PlacePlateBody feature={plate.payload} grain={plate.grain} time={time} />,
    slot,
  );
}
