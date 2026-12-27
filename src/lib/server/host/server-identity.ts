// What the panel itself knows about the server's identity: the owner's note and the address the
// internet sees. The address comes from a network card when one carries a public address; behind a
// router or a cloud NAT only an outside service can tell it, and that is asked on request only.
import { fake } from '#lib/server/fake.js';
import { isIP } from 'node:net';
import { isPublicAddress, safeFetch } from '#lib/server/platform/safe-fetch.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

/** Cloudflare's plain-text trace; asked by address, so it works without DNS, once per family. */
const TRACE_V4 = 'https://1.1.1.1/cdn-cgi/trace';
const TRACE_V6 = 'https://[2606:4700:4700::1111]/cdn-cgi/trace';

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
	const [v4, v6] = await Promise.allSettled(
		fake()
			? [Promise.resolve('8.8.4.4'), Promise.reject(new Error('no IPv6'))]
			: [askTrace(TRACE_V4), askTrace(TRACE_V6)]
	);
	const ip4 = v4.status === 'fulfilled' ? v4.value : null;
	const ip6 = v6.status === 'fulfilled' ? v6.value : null;
	const ip = ip4 ?? ip6;
	// a server without IPv6 fails there every time: what is worth telling is why IPv4 did
	if (!ip) throw v4.status === 'rejected' ? v4.reason : new Error('no public address');
	setSetting('public_ip', { ip, ip6, checkedAt: new Date().toISOString() });
	return ip;
}

async function askTrace(url: string): Promise<string> {
	const res = await safeFetch(url, { method: 'GET', timeoutMs: 10_000 });
	if (res.status !== 200) throw new Error(`1.1.1.1 answered ${res.status}`);
	const ip = parseTrace(res.text);
	if (!ip) throw new Error('1.1.1.1 answered without an address');
	return ip;
}

export type ServerAddresses = { v4: string | null; v6: string | null };
const SEEN_FOR_MS = 60 * 60_000;

/**
 * The addresses the internet sees, per family. A server that moved keeps the old one in its
 * settings, so they are asked again when the last answer is old; with `fresh` always, and then an
 * outside service that does not answer is an error instead of an old address.
 */
export async function serverAddresses(fresh = false, now = Date.now()): Promise<ServerAddresses> {
	const saved = getSetting('public_ip');
	const old = !saved || now - Date.parse(saved.checkedAt) > SEEN_FOR_MS;
	if (fresh || old)
		await lookupPublicIp().catch((err: unknown) => {
			if (fresh || !saved) throw err;
		});
	const { ip, ip6 } = getSetting('public_ip')!;
	return { v4: isIP(ip) === 4 ? ip : null, v6: ip6 ?? (isIP(ip) === 6 ? ip : null) };
}

export const serverNote = (): string => getSetting('server_note') ?? '';

export function saveServerNote(note: string): void {
	if (note) setSetting('server_note', note);
	else deleteSetting('server_note');
}
