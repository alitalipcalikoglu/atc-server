// Questions to the panel of another server over its REST API, with a key that it gave. Its answers
// are a stranger's: bounded and read by schema.
import { alertsOut, figuresOut } from './figures.js';
import { say, type EventText } from '#lib/server/notify/text.js';
import { NameError, resolverWorks } from '#lib/server/platform/names.js';
import {
	jsonBody,
	safeFetch,
	type SafeResponse,
	safeStream,
	type SafeStream
} from '#lib/server/platform/safe-fetch.js';
import type { ServerAlert, ServerFigures } from '#lib/servers.js';
import { errMessage } from '#lib/shared/error-message.js';
import { z } from 'zod';

export type Answer = { figures: ServerFigures; alerts: ServerAlert[] };

/**
 * Why there is no answer that counts. `unmeasured`: this server finds no name at all, the fault is
 * here. `changed`: the answer is another machine's.
 */
export class ServerProblem extends Error {
	constructor(
		readonly kind: 'down' | 'refused' | 'unmeasured' | 'changed',
		readonly reason: EventText
	) {
		super(kind);
	}
}

const TIMEOUT_MS = 10_000;

type Call = { body?: Record<string, unknown>; timeoutMs?: number; signal?: AbortSignal };

/** `body`: a change (POST). */
async function send(
	url: string,
	key: string,
	path: string,
	{ body, timeoutMs = TIMEOUT_MS, signal }: Call = {}
): Promise<SafeResponse> {
	try {
		return await safeFetch(
			`${url}/api/v1${path}`,
			{
				method: body ? 'POST' : 'GET',
				timeoutMs,
				headers: {
					authorization: `Bearer ${key}`,
					accept: 'application/json',
					...(body ? { 'content-type': 'application/json' } : {})
				},
				body: body && JSON.stringify(body),
				maxBytes: 1024 * 1024,
				signal,
				lane: 'checks'
			},
			// an administrator names the address, and a server of one's own is often on a private one
			{ allowHttp: true, allowPrivate: true }
		);
	} catch (e) {
		if (e instanceof NameError && e.unanswered && !(await resolverWorks()))
			throw new ServerProblem('unmeasured', say('dns_silent'));
		throw new ServerProblem('down', errMessage(e).slice(0, 300));
	}
}

/** What the other panel answers to a question or a change that it did not take. */
export class Declined extends Error {
	constructor(
		readonly status: number,
		readonly said: string
	) {
		super(said);
	}
}
const declined = z.object({ error: z.string().max(2000) });

/** One call of its API, past the questions of every minute: what it declines is a `Declined`. */
export async function callServer<T>(
	url: string,
	key: string,
	path: string,
	answer: z.ZodType<T>,
	call: Call = {}
): Promise<T> {
	const res = await send(url, key, path, call);
	let said: unknown = null;
	try {
		said = jsonBody(res);
	} catch (e) {
		if (res.status === 200) throw new ServerProblem('down', errMessage(e));
	}
	if (res.status !== 200)
		throw new Declined(res.status, declined.safeParse(said).data?.error ?? `HTTP ${res.status}`);
	const read = answer.safeParse(said);
	if (!read.success) throw new ServerProblem('down', say('server_too_old'));
	return read.data;
}

/** A file of the other panel, as it comes; to be closed by who reads it. */
export async function streamServer(
	url: string,
	key: string,
	path: string,
	signal?: AbortSignal
): Promise<SafeStream & { size: number; body: ReadableStream<Uint8Array> }> {
	const res = await safeStream(
		`${url}/api/v1${path}`,
		{ headers: { authorization: `Bearer ${key}` }, stallMs: 120_000, signal },
		{ allowHttp: true, allowPrivate: true }
	).catch((e: unknown) => {
		signal?.throwIfAborted();
		throw new ServerProblem('down', errMessage(e).slice(0, 300));
	});
	const { size, body } = res;
	if (res.status === 200 && size !== null && body) return { ...res, size, body };
	await res.close();
	throw new Declined(res.status, `HTTP ${res.status}`);
}

async function read(url: string, key: string, path: string): Promise<unknown> {
	const res = await send(url, key, path);
	if (res.status === 401) throw new ServerProblem('refused', say('server_key_unknown'));
	if (res.status === 403) throw new ServerProblem('refused', say('server_key_narrow'));
	if (res.status === 404) throw new ServerProblem('down', say('server_no_panel'));
	if (res.status !== 200) throw new ServerProblem('down', `HTTP ${res.status}`);
	if (res.truncated) throw new ServerProblem('down', say('server_no_panel'));
	try {
		return JSON.parse(res.text);
	} catch {
		throw new ServerProblem('down', say('server_no_panel'));
	}
}

export async function askServer(url: string, key: string): Promise<Answer> {
	const figures = figuresOut.safeParse(await read(url, key, '/server'));
	// a panel from before this feature knows the address, but not what is asked
	if (!figures.success) throw new ServerProblem('down', say('server_too_old'));
	const alerts = alertsOut.safeParse(await read(url, key, '/alerts'));
	if (!alerts.success) throw new ServerProblem('down', say('server_too_old'));
	return { figures: figures.data, alerts: alerts.data };
}
