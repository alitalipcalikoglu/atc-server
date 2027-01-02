import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { networkOf } from '#lib/server/platform/network.js';
import { readCapped } from '#lib/server/platform/read-capped.js';
import { RateLimiter } from '#lib/server/security/ratelimit.js';
import { answerGuard } from '#lib/server/standby/guard.js';
import type { RequestHandler } from './$types';

/** Wrong tokens, by address. */
const wrong = new RateLimiter(20, 15 * 60_000);
const input = z.object({ nonce: z.string().max(100).optional() }).strict();

// The word of another server that a guarded database may go on (lib/server/standby/lease.ts). The
// token of that guard is the key; it opens nothing else, so it needs no account and no API key.
export const POST: RequestHandler = async ({ params, request, getClientAddress }) => {
	const from = networkOf(getClientAddress());
	if (wrong.blockedFor(from) > 0) return json({ error: 'too_many_requests' }, { status: 429 });
	const token = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('authorization') ?? '');
	const body = await readCapped(request, 1000);
	let said: unknown;
	try {
		said = JSON.parse(body?.toString('utf8') || '{}');
	} catch {
		said = null;
	}
	const asked = input.safeParse(said);
	if (!token) {
		wrong.fail(from);
		return json({ error: 'unknown' }, { status: 401 });
	}
	if (!asked.success) return json({ error: 'invalid_body' }, { status: 400 });
	const reply = await answerGuard(params.id, token[1], asked.data.nonce);
	if (reply.status === 401) wrong.fail(from);
	return json(reply.body, { status: reply.status, headers: { 'cache-control': 'no-store' } });
};
