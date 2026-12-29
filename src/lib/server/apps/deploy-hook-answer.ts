// One call to the address of a deploy hook, from its first line to its answer; what a push does is in
// deploy-hooks.ts.
import {
	badSignatures,
	getHook,
	type HookReply,
	receiveHook
} from '#lib/server/apps/deploy-hooks.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { networkOf } from '#lib/server/platform/network.js';
import { readCapped } from '#lib/server/platform/read-capped.js';

/** GitHub caps push payloads at 25 MB but a push of a few commits is a few KB. */
const HOOK_BODY_CAP = 2 * 1024 * 1024;
/**
 * Bodies of calls held in memory at once. Each is up to HOOK_BODY_CAP and has to be whole before its
 * signature can be checked, so anybody who knows the address of a hook can make the panel hold one.
 */
export const HOOK_BODIES_MAX = 8;
let held = 0;

/**
 * One call to `/hooks/deploy/<id>` from its first line. What can be said without the body is said
 * before a byte of it is read (before: two megabytes were taken into memory for anybody,
 * as many at once as there were connections, and only then were the lock and the id looked at).
 */
export async function answerHook(
	id: string,
	request: Request,
	ip: string,
	db: Db = getDb()
): Promise<HookReply> {
	const large: HookReply = { status: 413, body: { error: 'payload too large' } };
	const wait = badSignatures.blockedFor(networkOf(ip));
	if (wait > 0)
		return { status: 429, body: { error: 'too many failed attempts', retryAfter: wait } };
	if (!getHook(id, db)) {
		// answers like a bad signature, and like one only after the whole body came, so ids cannot
		// be probed; none of the body is kept
		if ((await readCapped(request, HOOK_BODY_CAP, false)) === null) return large;
		badSignatures.fail(networkOf(ip));
		return { status: 401, body: { error: 'invalid signature' } };
	}
	if (held >= HOOK_BODIES_MAX)
		return { status: 429, body: { error: 'too many requests', retryAfter: 5 } };
	held++;
	let body: Buffer | null;
	try {
		body = await readCapped(request, HOOK_BODY_CAP);
	} finally {
		held--;
	}
	if (body === null) return large;
	return receiveHook(id, request.headers, body, ip, db);
}
