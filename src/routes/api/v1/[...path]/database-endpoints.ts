// The part of the API another panel asks for a copy of a database, and for its word as the third
// server of two (lib/server/standby).
import { z } from 'zod';
import { AREA } from '#lib/server/databases/database-actions.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { guarded } from '#lib/server/platform/action-kit.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { feedFile, feedOf, feedOut, offered, offeredOut } from '#lib/server/standby/feed.js';
import { handOver, setGuard, type Taker } from '#lib/server/standby/guard.js';
import { OtherGuard } from '#lib/server/standby/lease.js';
import { SAID } from '#lib/server/standby/link.js';
import { beginWitness, closeWitness, endWitness, watches } from '#lib/server/standby/witness.js';
import { WAL_PIECE } from '#lib/shared/agent/ops/rewind.js';
import { ApiFailure, type Endpoint, failureOf } from './endpoint.js';
import type { RequestEvent } from '@sveltejs/kit';

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const own = z.object({ id }).strict();
const copy = z.object({ id: z.string().regex(/^[0-9a-f]{10}$/) }).strict();
/** Of the guard the asking server has; null: none. */
const token = z.string().max(200).nullable();
const done = z.object({ ok: z.literal(true) });

const known = (name: string): DatabaseRow => {
	const row = getDatabase(name);
	if (!row) throw new ApiFailure(404, SAID.gone);
	return row;
};
const file = ({ size, body }: { size: number; body: ReadableStream<Uint8Array> }): Response =>
	new Response(body, {
		headers: {
			'content-type': 'application/octet-stream',
			'content-length': String(size),
			'cache-control': 'no-store, no-transform'
		}
	});

/** A change that is waited for, with its line in the audit log. */
async function changed(
	event: RequestEvent,
	kind: string,
	target: string,
	work: () => Job | Promise<void> | void,
	detail?: Record<string, unknown>
): Promise<{ ok: true }> {
	let others = false;
	const o = await guarded(
		event,
		AREA,
		kind,
		target,
		async () => {
			const job = await work();
			if (job) await follow(job, () => undefined);
		},
		detail,
		(e) => {
			others = e instanceof OtherGuard;
			return null;
		}
	);
	if (others) throw new ApiFailure(409, SAID.others);
	if (!o.ok) throw failureOf(o.error, o.reason);
	return { ok: true };
}

export const DATABASE_ENDPOINTS: Endpoint[] = [
	{
		method: 'GET',
		path: '/databases',
		scope: 'databases:read',
		summary: 'Every managed database, and whether another panel can keep a copy of it',
		response: offeredOut,
		handle: () => offered()
	},
	{
		method: 'GET',
		path: '/databases/{id}/log',
		scope: 'databases:read',
		summary: 'How a database stands and which pieces its log of changes has behind `after`',
		params: own,
		query: z.object({ after: z.string().regex(WAL_PIECE).optional() }).strict(),
		response: feedOut,
		handle: ({ params, query }) =>
			feedOf(known(params.id), (query.after as string | undefined) ?? null)
	},
	{
		method: 'GET',
		path: '/databases/{id}/log/{piece}',
		scope: 'databases:read',
		summary: 'One piece of the log, as a file: it holds the data itself',
		params: own.extend({ piece: z.string().max(60) }),
		response: z.string(),
		handle: async ({ params }) => file(await feedFile(known(params.id), { piece: params.piece }))
	},
	{
		method: 'GET',
		path: '/databases/{id}/base/{base}',
		scope: 'databases:read',
		summary: 'A copy of the whole database, as a file: it holds the data itself',
		params: own.extend({ base: z.string().regex(/^\d{1,15}$/) }),
		response: z.string(),
		handle: async ({ params }) =>
			file(await feedFile(known(params.id), { base: Number(params.base) }))
	},
	{
		method: 'POST',
		path: '/databases/{id}/hand-over',
		scope: 'databases:write',
		summary: 'Stop a database for good because another server runs it from now on',
		params: own,
		body: z
			.object({
				to: z.string().min(1).max(200),
				by: z.string().min(1).max(64),
				late: z.boolean(),
				token
			})
			.strict(),
		response: done.extend({ before: z.string().nullable() }),
		handle: async ({ event, params, body }) => {
			const row = known(params.id);
			const taker = body as Taker;
			const { to, late } = taker;
			let before: string | null = null;
			await changed(
				event,
				'hand.over',
				row.id,
				() => {
					const made = handOver(row, taker);
					before = made.before;
					return made.job;
				},
				{ to, late }
			);
			return { ok: true, before };
		}
	},
	{
		method: 'POST',
		path: '/databases/{id}/guard',
		scope: 'databases:write',
		summary: 'Let a database run only while another server says so, or no longer',
		params: own,
		body: z.object({ on: z.boolean(), token }).strict(),
		response: done.extend({ token: z.string().nullable() }),
		handle: async ({ event, params, body }) => {
			const row = known(params.id);
			const on = body.on as boolean;
			let token: string | null = null;
			await changed(
				event,
				'guard',
				row.id,
				() => {
					const made = setGuard(row, on, { token: body.token as string | null });
					token = made.token;
					return made.job;
				},
				{ on }
			);
			return { ok: true, token };
		}
	},
	{
		method: 'POST',
		path: '/witness/{id}',
		scope: 'databases:write',
		summary: 'Be the third server of a database and its copy: tell the first that it may go on',
		params: copy,
		body: z
			.object({
				// its address and nothing behind it: what is asked there is this panel's own choice
				url: z
					.url({ protocol: /^https?$/ })
					.max(300)
					.refine((u) => new URL(u).origin === u),
				remoteId: id,
				token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/)
			})
			.strict(),
		response: done,
		handle: ({ event, params, body }) => {
			const l = body as { url: string; remoteId: string; token: string };
			return changed(event, 'witness', l.remoteId, () => beginWitness({ id: params.id, ...l }), {
				url: l.url
			});
		}
	},
	{
		method: 'GET',
		path: '/witness/{id}',
		scope: 'databases:read',
		summary: 'Whether this server is the third one of this copy',
		params: copy,
		response: z.object({ watching: z.boolean() }),
		handle: ({ params }) => ({ watching: watches(params.id) })
	},
	{
		method: 'POST',
		path: '/witness/{id}/close',
		scope: 'databases:write',
		summary: 'Ask whether the copy may take the place; yes is final',
		params: copy,
		response: z.object({ closed: z.boolean() }),
		handle: ({ params }) => ({ closed: closeWitness(params.id) })
	},
	{
		method: 'POST',
		path: '/witness/{id}/end',
		scope: 'databases:write',
		summary: 'Be the third server no longer',
		params: copy,
		response: done,
		handle: ({ event, params }) =>
			changed(event, 'witness.end', params.id, () => endWitness(params.id))
	}
];
