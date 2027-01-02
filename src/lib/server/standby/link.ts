// A database on another server, as the copy of it here needs it: over the API of that server, with
// the key it gave to this one.
import { z } from 'zod';
import { callServer, Declined, streamServer } from '#lib/server/servers/ask.js';
import { inWords } from '#lib/server/servers/parts.js';
import { keyOf, type ServerRow } from '#lib/server/servers/servers.js';
import { type Feed, feedOut, offeredOut } from './feed.js';
import { OtherGuard } from './lease.js';

export type Piece = {
	size: number;
	body: ReadableStream<Uint8Array>;
	close?: () => Promise<unknown>;
};
export type Link = {
	feed(after: string | null): Promise<Feed>;
	base(id: number, signal: AbortSignal): Promise<Piece>;
	piece(name: string, signal?: AbortSignal): Promise<Piece>;
	/**
	 * It ends there; `late`: it runs here already. `token`: of its guard, when this server has it.
	 * Answers with another server that had taken it before; null: none.
	 */
	handOver(to: Here, how: { late: boolean; token: string | null }): Promise<string | null>;
	/** The token that gives the word; null when turned off, which takes the one it has. */
	guard(on: boolean, token: string | null): Promise<string | null>;
};
export type Here = { name: string; id: string };

const done = z.object({ ok: z.literal(true) });
/** Two refusals of the other panel that are told apart here. */
export const SAID = { gone: 'database not found', others: 'guarded by another server' } as const;
export const isGone = (e: unknown): boolean =>
	e instanceof Declined && e.status === 404 && e.said === SAID.gone;
const orOther = (e: unknown): never => {
	throw e instanceof Declined && e.said === SAID.others ? new OtherGuard() : e;
};

/** Longer than that server itself takes to stop a database or to make its container again. */
const CHANGE_MS = 15 * 60_000;
export function linkOf(server: ServerRow, remoteId: string): Link {
	const at = `/databases/${encodeURIComponent(remoteId)}`;
	const key = () => keyOf(server);
	return {
		feed: (after) =>
			callServer(server.url, key(), `${at}/log${after ? `?after=${after}` : ''}`, feedOut, {
				timeoutMs: 60_000
			}),
		base: (id, signal) => streamServer(server.url, key(), `${at}/base/${id}`, signal),
		piece: (name, signal) =>
			streamServer(server.url, key(), `${at}/log/${encodeURIComponent(name)}`, signal),
		handOver: async (to, { late, token }) =>
			(
				await callServer(
					server.url,
					key(),
					`${at}/hand-over`,
					done.extend({ before: z.string().max(300).nullable() }),
					{ body: { to: to.name, by: to.id, late, token }, timeoutMs: CHANGE_MS }
				).catch(orOther)
			).before,
		guard: async (on, token) =>
			(
				await callServer(
					server.url,
					key(),
					`${at}/guard`,
					done.extend({ token: z.string().max(200).nullable() }),
					{ body: { on, token }, timeoutMs: CHANGE_MS }
				).catch(orOther)
			).token
	};
}

/** What another server offers to keep a copy of. */
export const offeredBy = (server: ServerRow): Promise<z.infer<typeof offeredOut>> =>
	inWords(callServer(server.url, keyOf(server), '/databases', offeredOut));

/** The third server, which agrees that a copy takes the place or does not. */
export type WitnessLink = {
	begin(l: { url: string; remoteId: string; token: string }): Promise<void>;
	/** It knows the copy and gives the word. */
	watches(): Promise<boolean>;
	close(): Promise<boolean>;
	end(): Promise<void>;
};
export function witnessOf(server: ServerRow, id: string): WitnessLink {
	const ask = <T>(path: string, answer: z.ZodType<T>, body: Record<string, unknown> = {}) =>
		callServer(server.url, keyOf(server), `/witness/${id}${path}`, answer, {
			body,
			timeoutMs: 30_000
		});
	return {
		begin: async (l) => void (await ask('', done, l)),
		watches: async () =>
			(
				await callServer(
					server.url,
					keyOf(server),
					`/witness/${id}`,
					z.object({ watching: z.boolean() }),
					{ timeoutMs: 30_000 }
				)
			).watching,
		close: async () => (await ask('/close', z.object({ closed: z.boolean() }))).closed,
		end: async () => void (await ask('/end', done))
	};
}
