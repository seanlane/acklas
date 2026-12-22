import { readMigratedItem } from './storageMigrate';

export const FIRST_VISIT_DONE_KEY = 'acklas_first_visit_done';
export const LEGACY_FIRST_VISIT_DONE_KEY = 'mapcast_first_visit_done';

/** True after the visitor claimed or dismissed the first-visit overlay. */
export function readFirstVisitDone() {
  try {
    return (
      readMigratedItem(localStorage, FIRST_VISIT_DONE_KEY, LEGACY_FIRST_VISIT_DONE_KEY) ===
      '1'
    );
  } catch {
    return false;
  }
}

/** Persist that first-visit onboarding is finished. */
export function writeFirstVisitDone() {
  try {
    localStorage.setItem(FIRST_VISIT_DONE_KEY, '1');
    localStorage.removeItem(LEGACY_FIRST_VISIT_DONE_KEY);
  } catch {
    // private mode / quota
  }
}

/**
 * Show the overlay only for chart visitors who have neither a stored name
 * nor a prior dismiss/claim from this browser.
 */
export function shouldShowFirstVisit(storedName = '') {
  if (readFirstVisitDone()) return false;
  if (String(storedName || '').trim() !== '') return false;
  return true;
}
