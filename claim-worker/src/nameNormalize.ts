const LEET: Record<string, string> = {
	'0': 'o',
	'1': 'i',
	'3': 'e',
	'4': 'a',
	'5': 's',
	'7': 't',
	'@': 'a',
};

/**
 * Lowercase, apply the claim leet table (`+` stays a separator), drop spaces
 * and `@ : + - _`, then drop leftover non-alnum so pack punctuation cannot
 * survive into the matcher.
 */
export function normalizeClaimName(name: string): string {
	let s = name.toLowerCase();
	s = s.replace(/[013457@]/g, (ch) => LEET[ch] ?? ch);
	s = s.replace(/[\s@:+\-_]/g, '');
	return s.replace(/[^a-z0-9]/g, '');
}

/** Same pipeline as claim names, after stripping a trailing pack wildcard. */
export function normalizeSlurTerm(term: string): string {
	return normalizeClaimName(term.replace(/\*+$/, ''));
}
