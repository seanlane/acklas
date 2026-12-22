const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[i] = c >>> 0;
	}
	return table;
})();

const crc32 = (data: Uint8Array): number => {
	let c = 0xffffffff;
	for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};

const u16 = (n: number): Uint8Array => {
	const b = new Uint8Array(2);
	b[0] = n & 0xff;
	b[1] = (n >>> 8) & 0xff;
	return b;
};

const u32 = (n: number): Uint8Array => {
	const b = new Uint8Array(4);
	b[0] = n & 0xff;
	b[1] = (n >>> 8) & 0xff;
	b[2] = (n >>> 16) & 0xff;
	b[3] = (n >>> 24) & 0xff;
	return b;
};

const concat = (parts: Uint8Array[]): Uint8Array => {
	const len = parts.reduce((n, p) => n + p.length, 0);
	const out = new Uint8Array(len);
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
};

const encoder = new TextEncoder();

/** Uncompressed ZIP (store). Sync — format body builders cannot await. */
export function zipStore(files: Array<{ name: string; data: string | Uint8Array }>): Uint8Array {
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const file of files) {
		const name = encoder.encode(file.name);
		const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
		const crc = crc32(data);
		const local = concat([
			u32(0x04034b50),
			u16(20),
			u16(0),
			u16(0),
			u16(0),
			u16(0),
			u32(crc),
			u32(data.length),
			u32(data.length),
			u16(name.length),
			u16(0),
			name,
			data,
		]);
		const central = concat([
			u32(0x02014b50),
			u16(20),
			u16(20),
			u16(0),
			u16(0),
			u16(0),
			u16(0),
			u32(crc),
			u32(data.length),
			u32(data.length),
			u16(name.length),
			u16(0),
			u16(0),
			u16(0),
			u16(0),
			u32(0),
			u32(offset),
			name,
		]);
		locals.push(local);
		centrals.push(central);
		offset += local.length;
	}
	const centralDir = concat(centrals);
	const end = concat([
		u32(0x06054b50),
		u16(0),
		u16(0),
		u16(files.length),
		u16(files.length),
		u32(centralDir.length),
		u32(offset),
		u16(0),
	]);
	return concat([...locals, centralDir, end]);
}
