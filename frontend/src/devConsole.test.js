import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { installDevConsole } from './devConsole';
import { clearFlightPathPreview, getFlightPathPreview } from './flightPathsPreview';

describe('installDevConsole', () => {
  beforeEach(() => {
    delete window.__acklas;
    delete window.__mapcast;
    clearFlightPathPreview();
  });
  afterEach(() => {
    delete window.__acklas;
    delete window.__mapcast;
    clearFlightPathPreview();
  });

  it('exposes flashClaim / flashFlip / claimReveal / flightPath', () => {
    const triggerFlash = vi.fn();
    const triggerClaimReveal = vi.fn();
    const cleanup = installDevConsole({ triggerFlash, triggerClaimReveal });

    expect(window.__mapcast).toBeUndefined();

    window.__acklas.flashFlip('DFW');
    expect(triggerFlash).toHaveBeenCalledWith({ colo: 'DFW' }, { kind: 'flip' });

    window.__acklas.flashClaim(['SLC', 'DEN'], 'colo');
    expect(triggerFlash).toHaveBeenCalledWith(
      { colo: ['SLC', 'DEN'] },
      { kind: 'claim' },
    );

    window.__acklas.claimReveal({ colo: 'SLC' });
    expect(triggerClaimReveal).toHaveBeenCalledWith({ colo: 'SLC' });

    window.__acklas.flightPath({ region: 'US-TX', colo: 'DFW' });
    expect(getFlightPathPreview()).toEqual([{ region: 'US-TX', colo: 'DFW' }]);
    window.__acklas.clearFlightPaths();
    expect(getFlightPathPreview()).toEqual([]);

    cleanup();
    expect(window.__acklas).toBeUndefined();
    expect(window.__mapcast).toBeUndefined();
  });
});
