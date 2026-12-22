/**
 * Public IP mask (same contract as `api/claims/mask.go`).
 * IPv4 → first-octet.x.x.x. IPv6 → first 32 bits (two hextets) + "::".
 * Malformed input is returned as-is. Not the HTML-receipt first-hextet mask.
 */

const parseIPv4 = (ip: string): number[] | null => {
	const parts = ip.split('.');
	if (parts.length !== 4) return null;
	const octets: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		if (part.length > 1 && part.startsWith('0')) return null;
		const n = Number(part);
		if (n > 255) return null;
		octets.push(n);
	}
	return octets;
};

const parseHextets = (part: string): number[] | null => {
	if (part === '') return [];
	const bits = part.split(':');
	const out: number[] = [];
	for (const h of bits) {
		if (!/^[0-9a-fA-F]{1,4}$/.test(h)) return null;
		out.push(parseInt(h, 16));
	}
	return out;
};

/** Parse IPv6 (including IPv4-mapped / dotted tail) into 16 bytes. */
const parseIPv6 = (ip: string): Uint8Array | null => {
	if (!ip.includes(':')) return null;
	let s = ip;
	let v4tail: number[] | null = null;
	const lastColon = s.lastIndexOf(':');
	if (s.includes('.')) {
		if (lastColon < 0) return null;
		v4tail = parseIPv4(s.slice(lastColon + 1));
		if (!v4tail) return null;
		s = s.slice(0, lastColon);
	}

	const halves = s.split('::');
	if (halves.length > 2) return null;
	const left = parseHextets(halves[0] ?? '');
	const right = halves.length === 2 ? parseHextets(halves[1] ?? '') : [];
	if (!left || !right) return null;

	const tailHextets = v4tail ? 2 : 0;
	const explicit = left.length + right.length + tailHextets;
	if (halves.length === 1) {
		if (explicit !== 8) return null;
	} else if (explicit > 7) {
		return null;
	}

	const hextets = new Array<number>(8).fill(0);
	for (let i = 0; i < left.length; i++) hextets[i] = left[i];
	const rightStart = 8 - tailHextets - right.length;
	for (let i = 0; i < right.length; i++) hextets[rightStart + i] = right[i];
	if (v4tail) {
		hextets[6] = (v4tail[0] << 8) | v4tail[1];
		hextets[7] = (v4tail[2] << 8) | v4tail[3];
	}

	const bytes = new Uint8Array(16);
	for (let i = 0; i < 8; i++) {
		bytes[i * 2] = hextets[i] >> 8;
		bytes[i * 2 + 1] = hextets[i] & 0xff;
	}
	return bytes;
};

const isIPv4Mapped = (bytes: Uint8Array): boolean => {
	for (let i = 0; i < 10; i++) {
		if (bytes[i] !== 0) return false;
	}
	return bytes[10] === 0xff && bytes[11] === 0xff;
};

/** Mask a recorded IP for public live-feed notify. */
export function maskIp(ip: string): string {
	if (ip === '') return ip;
	const v4 = parseIPv4(ip);
	if (v4) return `${v4[0]}.x.x.x`;
	const v6 = parseIPv6(ip);
	if (!v6) return ip;
	if (isIPv4Mapped(v6)) return `${v6[12]}.x.x.x`;
	const h0 = (v6[0] << 8) | v6[1];
	const h1 = (v6[2] << 8) | v6[3];
	return `${h0.toString(16)}:${h1.toString(16)}::`;
}
