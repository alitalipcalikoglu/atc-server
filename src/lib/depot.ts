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
