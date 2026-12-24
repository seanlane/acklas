import { describe, it, expect, afterEach } from 'vitest';
import {
	isBlockedClaimName,
	loadedSlurTermCount,
	nameMatchesSlurList,
	normalizeClaimName,
	normalizeSlurTerm,
	resetSlurTermsForTest,
	setSlurTermsForTest,
} from '../src/nameBlocklist';
import { SLUR_TERMS } from '../src/slurTerms.generated';

const FIXTURES = ['blockedterm', 'xyz', 'twowords'];

afterEach(() => {
	resetSlurTermsForTest();
});

describe('normalizeClaimName', () => {
	it('lowercases and drops separators', () => {
		expect(normalizeClaimName('Foo-Bar')).toBe('foobar');
		expect(normalizeClaimName('a:b+c_d')).toBe('abcd');
		expect(normalizeClaimName('b@d')).toBe('bad');
	});

	it('maps the claim leet table and leaves + as a separator', () => {
		expect(normalizeClaimName('b10ck3d')).toBe('biocked');
		expect(normalizeClaimName('t3st')).toBe('test');
		expect(normalizeClaimName('te+st')).toBe('test');
		expect(normalizeClaimName('tes+')).toBe('tes');
	});
});

describe('nameMatchesSlurList fixtures', () => {
	it('matches case, separators, and leet', () => {
		expect(nameMatchesSlurList('BlockedTerm', FIXTURES)).toBe(true);
		expect(nameMatchesSlurList('blocked-term', FIXTURES)).toBe(true);
		expect(nameMatchesSlurList('t3stt3rm', ['testterm'])).toBe(true);
	});

	it('matches a length ≥ 4 term as a substring', () => {
		expect(nameMatchesSlurList('x_blockedterm', FIXTURES)).toBe(true);
		expect(nameMatchesSlurList('blockedtermzz', FIXTURES)).toBe(true);
	});

	it('matches short terms on the whole name only', () => {
		expect(nameMatchesSlurList('xyz', FIXTURES)).toBe(true);
		expect(nameMatchesSlurList('axyz', FIXTURES)).toBe(false);
		expect(nameMatchesSlurList('xyzz', FIXTURES)).toBe(false);
	});

	it('concatenates multi-word fixture phrases', () => {
		expect(normalizeSlurTerm('two words')).toBe('twowords');
		expect(nameMatchesSlurList('two-words', ['twowords'])).toBe(true);
		expect(nameMatchesSlurList('twowords', ['twowords'])).toBe(true);
	});

	it('strips a trailing pack wildcard on list terms', () => {
		expect(normalizeSlurTerm('blockedterm*')).toBe('blockedterm');
		expect(nameMatchesSlurList('blockedterm', ['blockedterm'])).toBe(true);
	});

	it('honors an allowlist exact match', () => {
		expect(nameMatchesSlurList('blockedterm', FIXTURES, ['blockedterm'])).toBe(false);
		expect(nameMatchesSlurList('xblockedterm', FIXTURES, ['blockedterm'])).toBe(true);
	});

	it('lets a clean name through', () => {
		expect(nameMatchesSlurList('alice', FIXTURES)).toBe(false);
		expect(nameMatchesSlurList('sean', FIXTURES)).toBe(false);
	});
});

describe('live Category.SLUR pack', () => {
	it('loads a non-empty SLUR subset', () => {
		expect(loadedSlurTermCount()).toBeGreaterThan(0);
		expect(SLUR_TERMS.every((term) => term === normalizeSlurTerm(term))).toBe(true);
	});

	it('uses the live list unless a test override is set', () => {
		setSlurTermsForTest(['blockedterm']);
		expect(isBlockedClaimName('blockedterm')).toBe(true);
		expect(isBlockedClaimName('alice')).toBe(false);
		resetSlurTermsForTest();
		expect(isBlockedClaimName('alice')).toBe(false);
	});
});
