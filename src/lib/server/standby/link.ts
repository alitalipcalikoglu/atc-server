// A database on another server, as the copy of it here needs it: over the API of that server, with
// the key it gave to this one.
import { z } from 'zod';
import { callServer, streamServer } from '#lib/server/servers/ask.js';
import { inWords } from '#lib/server/servers/parts.js';
import { keyOf, type ServerRow } from '#lib/server/servers/servers.js';
import { type Feed, feedOut, offeredOut } from './feed.js';

export type Piece = {
	size: number;
	body: ReadableStream<Uint8Array>;
	close?: () => Promise<unknown>;
};
export type Link = {
	feed(after: string | null): Promise<Feed>;
	base(id: number, signal: AbortSignal): Promise<Piece>;
	piece(name: string, signal?: AbortSignal): Promise<Piece>;
	/** It ends there; `late`: it runs here already. */
	handOver(to: string, late: boolean): Promise<void>;
	/** The token that gives the word; null when turned off. */
	guard(on: boolean): Promise<string | null>;
};

const done = z.object({ ok: z.literal(true) });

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
		handOver: async (to, late) =>
			void (await callServer(server.url, key(), `${at}/hand-over`, done, {
				body: { to, late },
				timeoutMs: CHANGE_MS
			})),
		guard: async (on) =>
			(
				await callServer(
					server.url,
					key(),
					`${at}/guard`,
					done.extend({ token: z.string().max(200).nullable() }),
					{ body: { on }, timeoutMs: CHANGE_MS }
				)
			).token
	};
}

/** What another server offers to keep a copy of. */
export const offeredBy = (server: ServerRow): Promise<z.infer<typeof offeredOut>> =>
	inWords(callServer(server.url, keyOf(server), '/databases', offeredOut));

/** The third server, which agrees that a copy takes the place or does not. */
export type WitnessLink = {
	begin(l: { url: string; remoteId: string; token: string }): Promise<void>;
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
		close: async () => (await ask('/close', z.object({ closed: z.boolean() }))).closed,
		end: async () => void (await ask('/end', done))
	};
}
