import { isRegisteredFormat } from './registry';

export type ParsedClaimPath = {
	/** Claim name after optional registered-ext split. */
	name: string;
	/** Lowercase registered extension, or null when no registered suffix. */
	ext: string | null;
};

/**
 * Split a `/claim/:segment` path segment into name + registered format ext.
 *
 * Last `.ext` is peeled only when `ext` is in the format registry.
 * Unknown suffixes stay in the segment (`sean.foo` → name `sean.foo`) and then
 * fail `validName` (dots are not allowed in names).
 */
export function parseClaimPathSegment(segment: string): ParsedClaimPath {
	const lastDot = segment.lastIndexOf('.');
	if (lastDot <= 0) {
		return { name: segment, ext: null };
	}
	const base = segment.slice(0, lastDot);
	const ext = segment.slice(lastDot + 1).toLowerCase();
	if (!base || !ext) {
		return { name: segment, ext: null };
	}
	if (isRegisteredFormat(ext)) {
		return { name: base, ext };
	}
	return { name: segment, ext: null };
}
