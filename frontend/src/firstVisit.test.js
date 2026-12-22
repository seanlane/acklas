import { describe, it, expect, beforeEach } from 'vitest';
import {
  FIRST_VISIT_DONE_KEY,
  LEGACY_FIRST_VISIT_DONE_KEY,
  readFirstVisitDone,
  shouldShowFirstVisit,
  writeFirstVisitDone,
} from './firstVisit';
import { CLAIM_NAME_KEY } from './claimName';

describe('firstVisit', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('shows when unset and no stored name', () => {
    expect(shouldShowFirstVisit('')).toBe(true);
    expect(readFirstVisitDone()).toBe(false);
  });

  it('hides when a stored name exists', () => {
    expect(shouldShowFirstVisit('alice')).toBe(false);
  });

  it('hides after dismiss/claim flag', () => {
    writeFirstVisitDone();
    expect(localStorage.getItem(FIRST_VISIT_DONE_KEY)).toBe('1');
    expect(shouldShowFirstVisit('')).toBe(false);
    expect(readFirstVisitDone()).toBe(true);
  });

  it('ignores unrelated claim-name key alone for the done flag', () => {
    localStorage.setItem(CLAIM_NAME_KEY, '');
    expect(shouldShowFirstVisit('')).toBe(true);
  });

  it('migrates the legacy first-visit flag', () => {
    localStorage.setItem(LEGACY_FIRST_VISIT_DONE_KEY, '1');
    expect(readFirstVisitDone()).toBe(true);
    expect(localStorage.getItem(FIRST_VISIT_DONE_KEY)).toBe('1');
    expect(localStorage.getItem(LEGACY_FIRST_VISIT_DONE_KEY)).toBeNull();
  });
});
