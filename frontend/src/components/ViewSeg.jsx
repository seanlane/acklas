import React from 'react';

/** Chart grain bar — Atlas + Colo first for balanced gameplay. */
export const GRAIN_OPTIONS = [
  ['atlas', 'Atlas'],
  ['colo', 'Colo'],
  ['country', 'Country'],
  ['region', 'Region'],
];

export const WINDOW_OPTIONS = [
  ['hourly', 'Hour'],
  ['daily', 'Day'],
  ['weekly', 'Week'],
  ['monthly', 'Month'],
  ['all-time', 'All'],
];

/**
 * Desktop: segmented buttons. ≤820px: CLAIM-style menu select (current + ▾).
 * @param {{ label: string, value: string, options: [string, string][], onChange: (v: string) => void }} props
 */
export default function ViewSeg({ label, value, options, onChange }) {
  return (
    <div className="view-seg">
      <div className="seg view-seg-buttons" role="group" aria-label={label}>
        {options.map(([opt, text]) => (
          <button
            key={opt}
            type="button"
            aria-pressed={value === opt}
            onClick={() => onChange(opt)}
          >
            {text}
          </button>
        ))}
      </div>
      <div className="view-seg-menu">
        <select
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map(([opt, text]) => (
            <option key={opt} value={opt}>
              {text}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
