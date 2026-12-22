import { describe, expect, it } from 'vitest';
import { readMigratedItem } from './storageMigrate';

function memStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    removeItem: (k) => {
      delete data[k];
    },
    snapshot: () => ({ ...data }),
  };
}

describe('readMigratedItem', () => {
  it('returns the new key when present', () => {
    const storage = memStorage({ acklas_x: 'new', mapcast_x: 'old' });
    expect(readMigratedItem(storage, 'acklas_x', 'mapcast_x')).toBe('new');
    expect(storage.snapshot()).toEqual({ acklas_x: 'new', mapcast_x: 'old' });
  });

  it('copies a legacy key forward and drops it', () => {
    const storage = memStorage({ mapcast_x: 'old' });
    expect(readMigratedItem(storage, 'acklas_x', 'mapcast_x')).toBe('old');
    expect(storage.snapshot()).toEqual({ acklas_x: 'old' });
  });

  it('returns null when both keys are missing', () => {
    expect(readMigratedItem(memStorage(), 'acklas_x', 'mapcast_x')).toBeNull();
  });
});
