/**
 * Slur / hate-term gate for new claim names.
 * Terms come from gitignored `slurTerms.generated.ts`, produced from
 * profanease English `Category.SLUR`. Do not vendor the list in git.
 * Do not call Profanease.check(); that matcher misses concatenated names.
 */
import { SLUR_TERMS } from './slurTerms.generated';
import { normalizeClaimName } from './nameNormalize';

export { normalizeClaimName, normalizeSlurTerm } from './nameNormalize';

/** Innocent-word exceptions. Add only after a real false positive. */
const ALLOWLIST: readonly string[] = [];

let termsOverride: readonly string[] | null = null;

/** Test seam — restore with `resetSlurTermsForTest()`. */
export function setSlurTermsForTest(terms: readonly string[] | null): void {
	termsOverride = terms;
}

export function resetSlurTermsForTest(): void {
	termsOverride = null;
}

export function activeSlurTerms(): readonly string[] {
	return termsOverride ?? SLUR_TERMS;
}

/** Count of generated SLUR terms. Does not expose the words. */
export function loadedSlurTermCount(): number {
	return SLUR_TERMS.length;
}

/**
 * True when `name` equals a list term, or contains a term of length ≥ 4.
 * Terms shorter than 4 match the whole normalized name only.
 * `terms` must already be normalized.
 */
export function nameMatchesSlurList(
	name: string,
	terms: readonly string[],
	allowlist: readonly string[] = ALLOWLIST,
): boolean {
	const n = normalizeClaimName(name);
	if (!n) return false;
	if (allowlist.some((a) => normalizeClaimName(a) === n)) return false;
	for (const term of terms) {
		if (!term) continue;
		if (term.length < 4) {
			if (n === term) return true;
		} else if (n === term || n.includes(term)) {
			return true;
		}
	}
	return false;
}

/** Production gate: generated Category.SLUR terms, or the test override. */
export function isBlockedClaimName(name: string): boolean {
	return nameMatchesSlurList(name, activeSlurTerms());
}
