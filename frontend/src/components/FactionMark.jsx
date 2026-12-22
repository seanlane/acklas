/** Compact fill × stroke × hatch (+ optional monogram) identity chip. */

import React, { useId } from 'react';
import { bannerTextColor, factionKit } from '../faction';
import { resolveColor } from '../factionColors';
import './FactionMark.css';

/**
 * @param {{ name: string, size?: 'sm' | 'md' | 'lg' | 'xl', showMono?: boolean, className?: string }} props
 */
export default function FactionMark({ name, size = 'sm', showMono = false, className = '' }) {
  const kit = factionKit(name);
  const uid = useId().replace(/:/g, '');
  const pid = `fm-${uid}`;
  const fillHex = resolveColor(kit.fillVar);
  const showHatch = kit.pattern !== 'solid';

  return (
    <span
      className={`faction-mark faction-mark--${size} ${className}`.trim()}
      style={{
        '--fm-fill': `var(${kit.fillVar})`,
        '--fm-stroke': `var(${kit.strokeVar})`,
        '--fm-ink': bannerTextColor(kit.fillVar),
      }}
      title={`${kit.fillVar} × ${kit.strokeVar} · ${kit.pattern}`}
      aria-hidden={showMono ? undefined : true}
    >
      <svg className="faction-mark__svg" viewBox="0 0 24 16" preserveAspectRatio="none">
        {showHatch ? (
          <defs>
            {/* Diagonals match hatchSprites.js geometry (not rotate()) so chips mirror the map.
                Include ±8 corner wrap lines so strokes stay seamless across tile boundaries. */}
            {kit.pattern === 'slash' && (
              <pattern id={`${pid}-h`} width="8" height="8" patternUnits="userSpaceOnUse">
                <path
                  d="M-2,-2 L10,10 M-2,6 L2,10 M6,-2 L10,2"
                  stroke={fillHex}
                  strokeWidth="1.5"
                  strokeOpacity="0.75"
                />
              </pattern>
            )}
            {kit.pattern === 'backslash' && (
              <pattern id={`${pid}-h`} width="8" height="8" patternUnits="userSpaceOnUse">
                <path
                  d="M10,-2 L-2,10 M2,-2 L-2,2 M10,6 L6,10"
                  stroke={fillHex}
                  strokeWidth="1.5"
                  strokeOpacity="0.75"
                />
              </pattern>
            )}
            {kit.pattern === 'cross' && (
              <pattern id={`${pid}-h`} width="8" height="8" patternUnits="userSpaceOnUse">
                <path
                  d="M-2,-2 L10,10 M-2,6 L2,10 M6,-2 L10,2 M10,-2 L-2,10 M2,-2 L-2,2 M10,6 L6,10"
                  stroke={fillHex}
                  strokeWidth="1.5"
                  strokeOpacity="0.75"
                />
              </pattern>
            )}
            {kit.pattern === 'dots' && (
              <pattern id={`${pid}-h`} width="6" height="6" patternUnits="userSpaceOnUse">
                <circle cx="3" cy="3" r="1.1" fill={fillHex} fillOpacity="0.75" />
              </pattern>
            )}
          </defs>
        ) : null}
        {/* Lighter wash than prior chrome chips so hatch punches through like map tiles. */}
        <rect width="24" height="16" fill={fillHex} fillOpacity="0.32" />
        {showHatch ? <rect width="24" height="16" fill={`url(#${pid}-h)`} /> : null}
      </svg>
      {showMono ? <span className="faction-mark__mono">{kit.monogram}</span> : null}
    </span>
  );
}
