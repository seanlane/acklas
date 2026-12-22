/** Coarse User-Agent class for claim attribution (not for scoring). */

export type UaClass =
	| 'browser'
	| 'curl'
	| 'wget'
	| 'python'
	| 'unfurler:discord'
	| 'unfurler:slack'
	| 'unfurler:twitter'
	| 'unfurler:facebook'
	| 'bot'
	| 'other'
	| 'unknown';

/**
 * Classify a User-Agent string into a coarse bucket.
 * Order matters: unfurler/bot checks before generic browser tokens.
 */
export function classifyUa(ua: string | null | undefined): UaClass {
	if (ua == null || ua.trim() === '') return 'unknown';
	const s = ua.toLowerCase();

	if (s.includes('discordbot')) return 'unfurler:discord';
	if (s.includes('slackbot') || s.includes('slack-img')) return 'unfurler:slack';
	if (s.includes('twitterbot')) return 'unfurler:twitter';
	if (s.includes('facebookexternalhit') || s.includes('facebot')) return 'unfurler:facebook';

	if (s.startsWith('curl/') || /\bcurl\b/.test(s)) return 'curl';
	if (s.startsWith('wget/') || /\bwget\b/.test(s)) return 'wget';
	if (s.includes('python-requests') || s.includes('python-urllib') || s.startsWith('python/')) {
		return 'python';
	}

	if (
		s.includes('bot') ||
		s.includes('spider') ||
		s.includes('crawler') ||
		s.includes('preview')
	) {
		return 'bot';
	}

	if (
		s.includes('mozilla/') ||
		s.includes('chrome/') ||
		s.includes('safari/') ||
		s.includes('firefox/') ||
		s.includes('edg/')
	) {
		return 'browser';
	}

	return 'other';
}
