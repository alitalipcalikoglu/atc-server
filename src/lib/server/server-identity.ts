// What the panel itself knows about the server's identity: the owner's note and the address the
// internet sees. The address comes from a network card when one carries a public address; behind a
// router or a cloud NAT only an outside service can tell it, and that is asked on request only.
import { isIP } from 'node:net';
import { isPublicAddress, safeFetch } from '#lib/server/notify/safe-fetch.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

/** Cloudflare's plain-text trace; asked by address, so it works without DNS and over IPv4. */
const TRACE_URL = 'https://1.1.1.1/cdn-cgi/trace';

export type PublicIp = { ip: string; source: 'interface' | 'lookup'; checkedAt: string | null };

/** `ip=203.0.113.7` in the trace answer; anything but a public address is refused. */
export function parseTrace(text: string): string | null {
	const ip = /^ip=(\S+)$/m.exec(text)?.[1] ?? '';
	return isIP(ip) && isPublicAddress(ip) ? ip : null;
}

/** The first public address on a network card, IPv4 before IPv6. */
export function interfaceIp(network: OpResult<'system.settings'>['network']): string | null {
	const all = [...network.flatMap((n) => n.ipv4), ...network.flatMap((n) => n.ipv6)];
	return all.map((a) => a.split('/')[0]).find((a) => isPublicAddress(a)) ?? null;
}

export function publicIp(network: OpResult<'system.settings'>['network']): PublicIp | null {
	const own = interfaceIp(network);
	if (own) return { ip: own, source: 'interface', checkedAt: null };
	const saved = getSetting('public_ip');
	return saved ? { ip: saved.ip, source: 'lookup', checkedAt: saved.checkedAt } : null;
}

export async function lookupPublicIp(): Promise<string> {
	let ip: string | null;
	if (process.env.ATC_E2E_FAKE_STATS === '1') ip = '8.8.4.4';
	else {
		const res = await safeFetch(TRACE_URL, { method: 'GET', timeoutMs: 10_000 });
		if (res.status !== 200) throw new Error(`1.1.1.1 answered ${res.status}`);
		ip = parseTrace(res.text);
	}
	if (!ip) throw new Error('1.1.1.1 answered without an address');
	setSetting('public_ip', { ip, checkedAt: new Date().toISOString() });
	return ip;
}

export const serverNote = (): string => getSetting('server_note') ?? '';

export function saveServerNote(note: string): void {
	if (note) setSetting('server_note', note);
	else deleteSetting('server_note');
}
