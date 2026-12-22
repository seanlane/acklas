import { feOrigin } from '../publicHosts';
import type { FormatBodyContext } from './claimText';
import {
	claimCoords,
	claimName,
	claimToken,
	csvEscape,
	publicFields,
	xmlEscape,
} from './claimText';

const fieldLines = (ctx: FormatBodyContext): Array<[string, string]> => {
	const token = claimToken(ctx);
	const pub = publicFields(ctx.payload);
	const rows: Array<[string, string]> = [['status', token]];
	for (const key of ['name', 'colo', 'country', 'region', 'time_ms', 'recordedIp'] as const) {
		if (pub[key] != null && pub[key] !== '') rows.push([key, String(pub[key])]);
	}
	return rows;
};

export function mdBody(ctx: FormatBodyContext): string {
	const lines = [`# ${claimToken(ctx)}`, ''];
	for (const [k, v] of fieldLines(ctx).slice(1)) lines.push(`- **${k}:** ${v}`);
	return lines.join('\n') + '\n';
}

export function csvBody(ctx: FormatBodyContext, sep: ',' | '\t' = ','): string {
	const rows = fieldLines(ctx);
	const header = rows.map(([k]) => k).join(sep);
	const values = rows.map(([, v]) => (sep === ',' ? csvEscape(v) : v.replace(/[\t\n\r]/g, ' '))).join(sep);
	return `${header}\n${values}\n`;
}

export function yamlBody(ctx: FormatBodyContext): string {
	return fieldLines(ctx)
		.map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
		.join('\n') + '\n';
}

export function tomlBody(ctx: FormatBodyContext): string {
	return fieldLines(ctx)
		.map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
		.join('\n') + '\n';
}

export function jsonlBody(ctx: FormatBodyContext): string {
	return `${JSON.stringify({ status: claimToken(ctx), ...publicFields(ctx.payload) })}\n`;
}

export function rtfBody(ctx: FormatBodyContext): string {
	const text = fieldLines(ctx)
		.map(([k, v]) => `${k}: ${v}`)
		.join('\\par ');
	return `{\\rtf1\\ansi ${text.replace(/\\/g, '\\\\').replace(/[{}]/g, '\\$&')}}\n`;
}

export function vcfBody(ctx: FormatBodyContext): string {
	const name = claimName(ctx) || 'acklas';
	const token = claimToken(ctx);
	return (
		'BEGIN:VCARD\r\n' +
		'VERSION:3.0\r\n' +
		`FN:${name}\r\n` +
		`NICKNAME:${name}\r\n` +
		`NOTE:${token}\r\n` +
		'END:VCARD\r\n'
	);
}

export function cssBody(ctx: FormatBodyContext): string {
	return `/* ${claimToken(ctx)} */\n`;
}

export function jsBody(ctx: FormatBodyContext): string {
	return `/* ${claimToken(ctx)} */\n`;
}

export function shBody(ctx: FormatBodyContext): string {
	return `#!/bin/sh\necho '${claimToken(ctx)}'\n`;
}

export function batBody(ctx: FormatBodyContext): string {
	return `@echo off\r\necho ${claimToken(ctx)}\r\n`;
}

export function ps1Body(ctx: FormatBodyContext): string {
	return `Write-Output '${claimToken(ctx)}'\n`;
}

export function srtBody(ctx: FormatBodyContext): string {
	return `1\n00:00:00,000 --> 00:00:02,000\n${claimToken(ctx)}\n`;
}

export function vttBody(ctx: FormatBodyContext): string {
	return `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n${claimToken(ctx)}\n`;
}

export function webmanifestBody(ctx: FormatBodyContext): string {
	const name = claimName(ctx) || 'acklas';
	const origin = (ctx.claimOrigin || 'https://acklas.com').replace(/\/+$/, '');
	const fe = feOrigin(origin);
	return JSON.stringify(
		{
			name: `${name} · ACKLas`,
			short_name: name,
			start_url: `${fe}/faction?name=${encodeURIComponent(name)}`,
			display: 'browser',
			description: claimToken(ctx),
		},
		null,
		2,
	);
}

export function kmlBody(ctx: FormatBodyContext): string {
	const token = claimToken(ctx);
	const coords = claimCoords(ctx.payload);
	const point = coords
		? `<Point><coordinates>${coords.lon},${coords.lat}</coordinates></Point>`
		: '';
	return (
		`<?xml version="1.0" encoding="UTF-8"?>` +
		`<kml xmlns="http://www.opengis.net/kml/2.2"><Document>` +
		`<name>${xmlEscape(token)}</name>` +
		`<Placemark><name>${xmlEscape(token)}</name>${point}</Placemark>` +
		`</Document></kml>`
	);
}

export function geojsonBody(ctx: FormatBodyContext): string {
	const coords = claimCoords(ctx.payload);
	const feature = {
		type: 'Feature',
		geometry: coords ? { type: 'Point', coordinates: [coords.lon, coords.lat] } : null,
		properties: { status: claimToken(ctx), ...publicFields(ctx.payload) },
	};
	return JSON.stringify({ type: 'FeatureCollection', features: [feature] }, null, 2);
}

export function gpxBody(ctx: FormatBodyContext): string {
	const token = claimToken(ctx);
	const coords = claimCoords(ctx.payload);
	const wpt = coords
		? `<wpt lat="${coords.lat}" lon="${coords.lon}"><name>${xmlEscape(token)}</name></wpt>`
		: '';
	return (
		`<?xml version="1.0" encoding="UTF-8"?>` +
		`<gpx version="1.1" creator="acklas" xmlns="http://www.topografix.com/GPX/1/1">` +
		`<metadata><name>${xmlEscape(token)}</name></metadata>` +
		wpt +
		`</gpx>`
	);
}
