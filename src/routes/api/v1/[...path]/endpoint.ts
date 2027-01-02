// What every endpoint of the API is made of: its shape, its failures, and the form action of a page
// it runs.
import { isActionFailure, isHttpError, isRedirect, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import type { ApiScope } from '#lib/api.js';
import {
	FAILURE_STATUS,
	failureHeaders,
	type FailureReason
} from '#lib/server/platform/failure.js';

type Action = (event: RequestEvent) => unknown;

export type Endpoint = {
	method: 'GET' | 'POST';
	/** `{name}` marks a path parameter. */
	path: string;
	/** Every endpoint needs one: an endpoint without a scope was open to any key. */
	scope: ApiScope;
	summary: string;
	params?: z.ZodObject;
	query?: z.ZodObject;
	body?: z.ZodObject;
	response: z.ZodType;
	/** A list: answers one page of it (`pageQuery`), the total and the next page in headers. */
	paged?: true;
	handle: (ctx: {
		event: RequestEvent;
		params: Record<string, string>;
		query: Record<string, unknown>;
		body: Record<string, unknown>;
	}) => unknown;
};

/** An endpoint's answer other than 200: what the action said, with its status. */
export class ApiFailure extends Error {
	constructor(
		readonly status: number,
		readonly error: string,
		readonly fieldErrors?: Record<string, string>,
		/** Sent with the answer: `Retry-After` of a busy server. */
		readonly headers: Record<string, string> = {},
		/** Said in the answer beside the status: `conflict`, `busy`, `unreachable`, `timeout`. */
		readonly reason?: FailureReason
	) {
		super(error);
	}
}

/** The failure of an action or a call as the API says it: the status of its reason, else 400. */
export const failureOf = (
	text: string,
	reason: FailureReason | null | undefined,
	fieldErrors?: Record<string, string>
): ApiFailure =>
	new ApiFailure(
		reason ? FAILURE_STATUS[reason] : 400,
		text,
		fieldErrors,
		failureHeaders(reason ?? null),
		reason ?? undefined
	);

/** Runs a page's form action with these fields, as if the page had posted them. */
export async function runFormAction(
	event: RequestEvent,
	action: Action,
	page: string,
	params: Record<string, string>,
	fields: Record<string, string>
): Promise<Record<string, unknown>> {
	const url = new URL(`${page}?/api`, event.url.origin);
	const request = new Request(url, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields)
	});
	let out: unknown;
	try {
		out = await action({ ...event, request, url, params });
	} catch (err) {
		if (isHttpError(err)) throw new ApiFailure(err.status, err.body.message);
		if (isRedirect(err)) throw new ApiFailure(403, 'forbidden');
		throw err;
	}
	if (isActionFailure(out)) {
		const data = (out.data ?? {}) as { error?: string; message?: string };
		throw new ApiFailure(out.status, data.error ?? data.message ?? 'failed');
	}
	const o = (out ?? {}) as {
		ok?: boolean;
		error?: string;
		fieldErrors?: Record<string, string>;
		reason?: FailureReason;
	};
	if (o.ok === false) throw failureOf(o.error ?? 'failed', o.reason, o.fieldErrors);
	const rest: Record<string, unknown> = { ...o };
	delete rest.kind;
	delete rest.ok;
	return { ok: true, ...rest };
}

export const actionResult = z
	.object({ ok: z.literal(true), jobId: z.string().optional() })
	.catchall(z.unknown());
