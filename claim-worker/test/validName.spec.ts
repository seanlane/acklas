import { describe, it, expect } from 'vitest';
import { validName, NAME_CHAR_PATTERN } from '../src/validName';

const MAX = 40;

describe('validName charset', () => {
	it('allows alnum and @ : + - _', () => {
		for (const name of ['sean', 'foo-bar', 'a@b', 'a+b', 'Foo_Bar', 'a:b', '9lives']) {
			expect(validName(name, MAX), name).toBe(true);
		}
	});

	it('enforces length', () => {
		expect(validName('', MAX)).toBe(false);
		expect(validName('a'.repeat(MAX), MAX)).toBe(true);
		expect(validName('a'.repeat(MAX + 1), MAX)).toBe(false);
	});

	it('rejects path and shell metacharacters', () => {
		expect(validName('a/b', MAX)).toBe(false);
		expect(validName('a^b', MAX)).toBe(false);
		expect(validName('a!b', MAX)).toBe(false);
		expect(validName('a*b', MAX)).toBe(false);
		expect(validName('/', MAX)).toBe(false);
		expect(validName('*', MAX)).toBe(false);
	});

	it('rejects spaces and other punctuation', () => {
		expect(validName('a b', MAX)).toBe(false);
		expect(validName('a?b', MAX)).toBe(false);
		expect(validName('a#b', MAX)).toBe(false);
		expect(validName('a%b', MAX)).toBe(false);
	});

	it('rejects dots so unknown path suffixes cannot become names', () => {
		expect(validName('x.y', MAX)).toBe(false);
		expect(validName('example.com', MAX)).toBe(false);
		expect(validName('abc.docx2', MAX)).toBe(false);
		expect(NAME_CHAR_PATTERN.test('example.com')).toBe(false);
		expect(NAME_CHAR_PATTERN.test('alice')).toBe(true);
	});

	it('still rejects dropped ipv4.games extras', () => {
		expect(NAME_CHAR_PATTERN.test('https://x')).toBe(false);
		expect(NAME_CHAR_PATTERN.test('eh!tel')).toBe(false);
	});
});
