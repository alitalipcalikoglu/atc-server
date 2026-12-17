// /etc/os-release: which system this is.
import { readFileSync } from 'node:fs';

export type OsRelease = Record<string, string>;

export function parseOsRelease(text: string): OsRelease {
	const out: OsRelease = {};
	for (const line of text.split('\n')) {
		const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
		if (m) out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2');
	}
	return out;
}

export function osRelease(): OsRelease {
	try {
		return parseOsRelease(readFileSync('/etc/os-release', 'utf8'));
	} catch {
		return {};
	}
}
