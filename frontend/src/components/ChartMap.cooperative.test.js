import { describe, it, expect, vi } from 'vitest';
import { syncCooperativeGestures } from './ChartMap';

describe('syncCooperativeGestures', () => {
  it('enables on mobile, disables on desktop', () => {
    const enable = vi.fn();
    const disable = vi.fn();
    const map = { cooperativeGestures: { enable, disable } };

    syncCooperativeGestures(map, true);
    expect(enable).toHaveBeenCalledOnce();
    expect(disable).not.toHaveBeenCalled();

    syncCooperativeGestures(map, false);
    expect(disable).toHaveBeenCalledOnce();
  });

  it('no-ops without a handler', () => {
    expect(() => syncCooperativeGestures(null, true)).not.toThrow();
    expect(() => syncCooperativeGestures({}, true)).not.toThrow();
  });
});
