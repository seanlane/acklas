import { describe, it, expect } from 'vitest';
import { parseClaimPathSegment, isRegisteredFormat, FORMAT_REGISTRY } from '../src/formats';

describe('parseClaimPathSegment', () => {
	it.each([
		{ segment: 'sean', name: 'sean', ext: null },
		{ segment: 'sean.foo', name: 'sean.foo', ext: null },
		{ segment: 'sean.gif', name: 'sean', ext: 'gif' },
		{ segment: 'sean.jpg', name: 'sean', ext: 'jpg' },
		{ segment: 'sean.docx', name: 'sean', ext: 'docx' },
		{ segment: 'sean.GIF', name: 'sean', ext: 'gif' },
		{ segment: 'a.b.c.gif', name: 'a.b.c', ext: 'gif' },
		{ segment: 'a.b.c.foo', name: 'a.b.c.foo', ext: null },
		{ segment: '.gif', name: '.gif', ext: null },
		{ segment: 'gif', name: 'gif', ext: null },
		{ segment: 'user@host.gif', name: 'user@host', ext: 'gif' },
	])('$segment → name=$name ext=$ext', ({ segment, name, ext }) => {
		expect(parseClaimPathSegment(segment)).toEqual({ name, ext });
	});

	it('only peels extensions present in FORMAT_REGISTRY', () => {
		expect(isRegisteredFormat('gif')).toBe(true);
		expect(isRegisteredFormat('foo')).toBe(false);
		expect(Object.keys(FORMAT_REGISTRY)).toContain('gif');
	});
});
