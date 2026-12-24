// Whether an address that a site, a path of a site or a container's port sends its visitors to is
// the panel's own port on this server. Such a site would open the panel's sign-in under its own
// name to everybody, whatever the panel's own access says (VPN only), and every request through it
// reaches the panel without the proxy's word on the visitor: all of them count as one local address
// for the sign-in locks and the audit log (audit 2026-12-23).
import { networkInterfaces } from 'node:os';
import { config } from '#lib/server/config.js';

/**
 * An IPv4 address as the C library reads it, which is how a resolver may read what Caddy is given:
 * one to four parts, each decimal, octal (`0177`) or hex (`0x7f`), the last one filling what is
 * left (`127.1`, `2130706433`). Null for anything else (a name).
 */
export function aton(host: string): number | null {
	const parts = host.split('.');
	if (parts.length < 1 || parts.length > 4) return null;
	const values: number[] = [];
	for (const p of parts) {
		if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(p)) return null;
		const v = /^0x/i.test(p)
			? parseInt(p.slice(2), 16)
			: /^0[0-7]+$/.test(p)
				? parseInt(p, 8)
				: parseInt(p, 10);
		if (!Number.isFinite(v)) return null;
		values.push(v);
	}
	const last = values.pop()!;
	const room = 2 ** (8 * (4 - values.length));
	if (values.some((v) => v > 255) || last >= room) return null;
	return values.reduce((sum, v, i) => sum + v * 2 ** (8 * (3 - i)), 0) + last;
}

/** The IPv4 addresses of this server's own interfaces. */
export function ownAddresses(): string[] {
	return Object.values(networkInterfaces())
		.flat()
		.flatMap((a) => (a?.family === 'IPv4' ? [a.address] : []));
}

export type Panel = { port: number; domain?: string | null };

/** The panel as this server runs it: its port, and the name or address it is opened under. */
export function thisPanel(): Panel {
	let domain: string | null = null;
	try {
		domain = config.ORIGIN ? new URL(config.ORIGIN).hostname : null;
	} catch {
		// an address nobody can open names no host
	}
	return { port: config.PORT, domain };
}

/**
 * True for `<this server>:<panel port>`: every local address (127.0.0.0/8, 0.0.0.0, `localhost`),
 * the server's own addresses and the panel's own name. `target` is an upstream as the forms keep
 * it (`host:port`, `https://host:port`). Another name that points here is not seen: only the
 * resolver knows it, and only an administrator can write one.
 */
export function leadsToPanel(
	target: string,
	panel: Panel,
	own: readonly string[] = ownAddresses()
): boolean {
	const bare = target.toLowerCase().replace(/^https?:\/\//, '');
	const i = bare.lastIndexOf(':');
	if (i < 0 || Number(bare.slice(i + 1)) !== panel.port) return false;
	const host = bare.slice(0, i).replace(/\.$/, '');
	if (host === 'localhost' || host.endsWith('.localhost')) return true;
	if (panel.domain && host === panel.domain.toLowerCase()) return true;
	const ip = aton(host);
	if (ip === null) return false;
	if (Math.floor(ip / 2 ** 24) === 127 || ip === 0) return true;
	return own.some((a) => aton(a) === ip);
}
