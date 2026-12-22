import { readMigratedItem } from './storageMigrate';

export const CLAIM_NAME_KEY = 'acklas_claim_name';
export const LEGACY_CLAIM_NAME_KEY = 'mapcast_claim_name';
/** Same-tab signal when the stored claim name changes (Header ↔ first-visit). */
export const CLAIM_NAME_CHANGED = 'acklas:claim-name';

/** The claim name this browser last used, or '' when unset/unavailable. */
export function readStoredName() {
  try {
    return readMigratedItem(localStorage, CLAIM_NAME_KEY, LEGACY_CLAIM_NAME_KEY) || '';
  } catch {
    return '';
  }
}

/** Persist the claim name; ignore private-mode and quota failures. */
export function writeStoredName(name) {
  try {
    localStorage.setItem(CLAIM_NAME_KEY, name);
    localStorage.removeItem(LEGACY_CLAIM_NAME_KEY);
  } catch {
    // private mode / quota
  }
  try {
    window.dispatchEvent(
      new CustomEvent(CLAIM_NAME_CHANGED, { detail: String(name || '') }),
    );
  } catch {
    // non-DOM
  }
}
