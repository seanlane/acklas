import { describe, it, expect, vi } from 'vitest';
import { flashIdList, syncFlashFeatureState } from './flashIdsUtil';

describe('flashIdList', () => {
  it('normalizes scalars and arrays', () => {
    expect(flashIdList(null)).toEqual([]);
    expect(flashIdList('DFW')).toEqual(['DFW']);
    expect(flashIdList(['DFW', 'DEN'])).toEqual(['DFW', 'DEN']);
  });
});

describe('syncFlashFeatureState', () => {
  it('sets claim flash and clears prev', () => {
    const setFeatureState = vi.fn();
    const map = { setFeatureState };
    syncFlashFeatureState({
      map,
      sourceId: 'territories_mvt',
      sourceLayer: 'colo',
      prev: ['OLD'],
      next: ['DFW'],
      kind: 'claim',
    });
    expect(setFeatureState).toHaveBeenCalledWith(
      { source: 'territories_mvt', sourceLayer: 'colo', id: 'OLD' },
      { flash: false, flipFlash: false },
    );
    expect(setFeatureState).toHaveBeenCalledWith(
      { source: 'territories_mvt', sourceLayer: 'colo', id: 'DFW' },
      { flash: true, flipFlash: false },
    );
  });

  it('sets flipFlash for flip kind', () => {
    const setFeatureState = vi.fn();
    syncFlashFeatureState({
      map: { setFeatureState },
      sourceId: 'territories',
      prev: [],
      next: ['YYZ'],
      kind: 'flip',
    });
    expect(setFeatureState).toHaveBeenCalledWith(
      { source: 'territories', id: 'YYZ' },
      { flash: false, flipFlash: true },
    );
  });
});
