import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ViewSeg, { GRAIN_OPTIONS } from './ViewSeg';

function Harness() {
  const [geo, setGeo] = useState('country');
  return (
    <div>
      <ViewSeg label="Grain" value={geo} options={GRAIN_OPTIONS} onChange={setGeo} />
      <span data-testid="val">{geo}</span>
    </div>
  );
}

describe('ViewSeg', () => {
  it('seg button and mobile select both drive onChange', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Region' }));
    expect(screen.getByTestId('val')).toHaveTextContent('region');

    await user.selectOptions(screen.getByRole('combobox', { name: 'Grain' }), 'colo');
    expect(screen.getByTestId('val')).toHaveTextContent('colo');
  });

  it('chart GRAIN_OPTIONS lead with Atlas then Colo', () => {
    expect(GRAIN_OPTIONS.map(([k]) => k)).toEqual(['atlas', 'colo', 'country', 'region']);
  });
});
