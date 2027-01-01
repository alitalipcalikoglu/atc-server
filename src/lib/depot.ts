// The backup service: this panel keeps the backups of others (Backups › Backup service). Pure, for
// the page that gives out a connection code and the page that takes one.
import { z } from 'zod';

/** What another panel needs to use its repository here, in one line somebody can paste. */
const connection = z
	.object({
		url: z.url({ protocol: /^https?$/ }).max(500),
		user: z.string().regex(/^[a-z0-9-]{1,40}$/),
		secret: z.string().min(1).max(512),
		password: z.string().min(1).max(512)
	})
	.strict();
export type DepotConnection = z.infer<typeof connection>;

export const DEPOT_KEEP_DAYS = [7, 15, 30, 90, 180, 365] as const;
/** After how many days without a backup the owner is told; 0: never. */
export const DEPOT_QUIET_DAYS = [2, 4, 9, 35, 0] as const;
export type DepotState = 'off' | 'running' | 'starting' | 'unhealthy' | 'stopped' | 'unknown';

/** What the page shows of the service; `server` is null while there is none. */
export type DepotView = {
	dockerReady: boolean | null;
	/** The DNS provider can point a new name at this server. */
	dns: boolean;
	service: {
		state: DepotState;
		enabled: boolean;
		folder: string;
		address: string | null;
		siteId: string | null;
		/** Its removal was cut short: only that can be done to it. */
		leaving: boolean;
	} | null;
	clients: {
		user: string;
		name: string;
		keepDays: number;
		maxBytes: number | null;
		quietDays: number;
		usedBytes: number | null;
		lastBackupAt: string | null;
		/** Its removal was cut short: only that can be done to it. */
		leaving: boolean;
	}[];
};

/** A name of a service and of a folder made from what the owner calls the server; none twice. */
export function depotUser(name: string, taken: readonly string[]): string {
	const plain = name
		.toLocaleLowerCase('tr')
		.replaceAll('ı', 'i')
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, (s) => (/^[\u0300-\u036f]+$/.test(s) ? '' : '-'))
		.replace(/^[^a-z]+|-+$/g, '')
		.slice(0, 24)
		.replace(/-+$/, '');
	const base = plain || 'sunucu';
	for (let i = 1; ; i++) {
		const user = i === 1 ? base : `${base}-${i}`;
		if (!taken.includes(user)) return user;
	}
}

/** Says what the line is, and of which form; another form gets another number. */
const MARK = 'atc-depot-1.';

export function connectionCode(c: DepotConnection): string {
	const bytes = new TextEncoder().encode(JSON.stringify(connection.parse(c)));
	return (
		MARK +
		btoa(String.fromCharCode(...bytes))
			.replaceAll('+', '-')
			.replaceAll('/', '_')
			.replace(/=+$/, '')
	);
}

/** Null: not a code, cut short, or of a newer panel. Line breaks a mail program put in are left out. */
export function readConnectionCode(text: string): DepotConnection | null {
	const code = text.replace(/\s+/g, '');
	if (!code.startsWith(MARK) || code.length > 4000) return null;
	try {
		const raw = atob(code.slice(MARK.length).replaceAll('-', '+').replaceAll('_', '/'));
		const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
		return connection.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
	} catch {
		return null;
	}
}
