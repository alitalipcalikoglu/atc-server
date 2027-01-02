// What runs on another server, and its start and stop from here: over the API of that server, as
// far as the key it gave allows. Nothing of it is kept.
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { renderText } from '#lib/server/notify/text.js';
import type { PartAction, PartKind, ServerPart } from '#lib/servers.js';
import { callServer, Declined, ServerProblem } from './ask.js';
import { keyOf, type ServerRow } from './servers.js';

const text = z.string().max(2000);
const apps = z.array(
	z.object({
		id: text,
		name: text,
		port: z.number(),
		processKnown: z.boolean(),
		process: z.object({ status: text }).nullable()
	})
);
const containers = z.array(z.object({ name: text, image: text, state: text }));
const services = z.array(z.object({ name: text, description: text, active: text }));

/** What pm2 and the container engine call a state, as systemd calls it; anything else is `inactive`. */
const STATES: Record<string, string> = {
	online: 'active',
	running: 'active',
	launching: 'activating',
	'waiting restart': 'activating',
	restarting: 'activating',
	stopping: 'deactivating',
	removing: 'deactivating',
	errored: 'failed',
	dead: 'failed',
	paused: 'unknown'
};
const stateOf = (said: string): string => STATES[said] ?? 'inactive';

/** The failure of a call in the language of the page. */
export function callText(e: unknown): string | null {
	if (e instanceof ServerProblem) return renderText(e.reason);
	if (!(e instanceof Declined)) return null;
	if (e.status === 401) return m.event_server_key_unknown();
	if (e.status === 403) return m.servers_key_lacks();
	// a panel from before this could be asked has no such address
	if (e.status === 404 && e.said === 'not_found') return m.event_server_too_old();
	// the web server of that machine answers for a panel that is stopped
	if (e.said === `HTTP ${e.status}` && [502, 503, 504].includes(e.status))
		return m.servers_panel_stopped({ status: e.status });
	return m.servers_declined({ reason: e.said });
}
export const inWords = <T>(work: Promise<T>): Promise<T> =>
	work.catch((e: unknown) => {
		const said = callText(e);
		throw said === null ? e : new Error(said, { cause: e });
	});

/** As many as the API gives in one answer, and no more pages than a server can have use for. */
const PAGE = 500;
const PAGES = 10;
async function every<T>(row: ServerRow, path: string, answer: z.ZodType<T[]>): Promise<T[]> {
	const all: T[] = [];
	for (let page = 0; page < PAGES; page++) {
		const got = await callServer(
			row.url,
			keyOf(row),
			`${path}?limit=${PAGE}&offset=${page * PAGE}`,
			answer,
			{ timeoutMs: 30_000 }
		);
		all.push(...got);
		if (got.length < PAGE) break;
	}
	return all;
}

const READ: Record<PartKind, (row: ServerRow) => Promise<ServerPart[]>> = {
	apps: async (row) =>
		(await every(row, '/apps', apps)).map((a) => ({
			id: a.id,
			name: a.name,
			detail: m.servers_part_port({ port: a.port }),
			state: a.processKnown ? stateOf(a.process?.status ?? '') : 'unknown'
		})),
	containers: async (row) =>
		(await every(row, '/containers', containers)).map((c) => ({
			id: c.name,
			name: c.name,
			detail: c.image,
			state: stateOf(c.state)
		})),
	services: async (row) =>
		(await callServer(row.url, keyOf(row), '/services', services, { timeoutMs: 30_000 })).map(
			(s) => ({ id: s.name, name: s.name, detail: s.description, state: s.active })
		)
};
export const partsOf = (row: ServerRow, kind: PartKind): Promise<ServerPart[]> =>
	inWords(READ[kind](row));

/** Longer than that server itself waits for a service or a container to stop. */
const ACTION_MS = 180_000;
export const actOnPart = async (
	row: ServerRow,
	kind: PartKind,
	id: string,
	action: PartAction
): Promise<void> =>
	void (await inWords(
		callServer(
			row.url,
			keyOf(row),
			`/${kind}/${encodeURIComponent(id)}/${action}`,
			z.object({ ok: z.literal(true) }),
			{ body: {}, timeoutMs: ACTION_MS }
		)
	));
