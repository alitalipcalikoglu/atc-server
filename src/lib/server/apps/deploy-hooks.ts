// Automatic deploy on a git push. The push service (GitHub, Gitea, Forgejo, GitLab) calls
// `/hooks/deploy/<id>`; the request is accepted only with a valid signature made with the target's
// secret. A push to the deployed branch starts the same git deploy as the "Deploy from git" button;
// one that arrives while a deploy runs is queued (the next deploy takes the newest commit), and the
// commit already running is not deployed twice.
import { onPushGivenUp } from '#lib/server/notify/rules.js';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AUTO_DEPLOY_ACTOR } from '#lib/apps.js';
import { appSource, getApp, type AppSource } from '#lib/server/apps/apps.js';
import { liveCommit } from '#lib/server/apps/deploy-records.js';
import { audit } from '#lib/server/platform/audit.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deployHook, jobQueue } from '#lib/server/db/schema.js';
import {
	enqueue,
	finishQueued,
	registerQueueHandler,
	startQueued
} from '#lib/server/platform/job-queue.js';
import { deployJobKind, startDeploy, type DeployTarget } from '#lib/server/apps/deploy-jobs.js';
import { getGitAccount, hostRef } from '#lib/server/git/git-accounts.js';
import { createPushHook, deletePushHook, type HostRef } from '#lib/server/git/git-host.js';
import { jobHooks, JobConflictError, runningJob } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';
import { readCapped } from '#lib/server/platform/read-capped.js';
import { RateLimiter } from '#lib/server/security/ratelimit.js';
import { siteSource } from '#lib/server/sites/site-deploy.js';
import { getSite } from '#lib/server/sites/sites.js';

export type DeployHookRow = typeof deployHook.$inferSelect;
export type HookResult = 'started' | 'queued' | 'skipped' | 'ignored' | 'refused';

/** The actor deploys started by a push are recorded under (the deploy history translates it). */
const HOOK_ACTOR = AUTO_DEPLOY_ACTOR;
/** GitHub caps push payloads at 25 MB but a push of a few commits is a few KB. */
export const HOOK_BODY_CAP = 2 * 1024 * 1024;
export const hookPath = (id: string) => `/hooks/deploy/${id}`;

const newId = () => randomBytes(18).toString('base64url');
const newSecret = () => randomBytes(32).toString('base64url');

// ---- storage -------------------------------------------------------------------------------------

export function getHookFor(
	kind: DeployTarget,
	targetId: string,
	db: Db = getDb()
): DeployHookRow | undefined {
	return db
		.select()
		.from(deployHook)
		.where(and(eq(deployHook.targetKind, kind), eq(deployHook.targetId, targetId)))
		.get();
}

export const getHook = (id: string, db: Db = getDb()): DeployHookRow | undefined =>
	db.select().from(deployHook).where(eq(deployHook.id, id)).get();

/** `seenHead` of a hook whose branch could not be read when it was turned on. */
export const HEAD_UNKNOWN = '';

/**
 * Turns automatic deploys on; returns the row and the secret, shown to the user this once. `head`:
 * the last commit of the branch now, from which on a push is a new one. Without it that is what
 * runs; without either every commit found later counts as new, rather than one that is lost.
 */
export function enableHook(
	kind: DeployTarget,
	targetId: string,
	db: Db = getDb(),
	head: string | null = null
): { row: DeployHookRow; secret: string } {
	const existing = getHookFor(kind, targetId, db);
	if (existing) return { row: existing, secret: decryptSecret(existing.secretEnc) };
	const secret = newSecret();
	const row: DeployHookRow = {
		id: newId(),
		targetKind: kind,
		targetId,
		secretEnc: encryptSecret(secret),
		githubHookId: null,
		lastAt: null,
		lastResult: null,
		lastCommit: null,
		seenHead: head ?? liveCommit(targetId, kind, db) ?? HEAD_UNKNOWN,
		createdAt: new Date().toISOString()
	};
	db.insert(deployHook).values(row).run();
	return { row, secret };
}

/** A new secret; the old one stops working at once. */
export function rotateSecret(kind: DeployTarget, targetId: string, db: Db = getDb()): string {
	const row = getHookFor(kind, targetId, db);
	if (!row) throw new Error('automatic deploy is off');
	const secret = newSecret();
	db.update(deployHook)
		.set({ secretEnc: encryptSecret(secret) })
		.where(eq(deployHook.id, row.id))
		.run();
	return secret;
}

export const hookSecret = (row: Pick<DeployHookRow, 'secretEnc'>): string =>
	decryptSecret(row.secretEnc);

/** Removes the hook row (and nothing on GitHub: `removeFromGitHub` does that first). */
export function disableHook(kind: DeployTarget, targetId: string, db: Db = getDb()): void {
	db.delete(deployHook)
		.where(and(eq(deployHook.targetKind, kind), eq(deployHook.targetId, targetId)))
		.run();
	db.delete(jobQueue)
		.where(eq(jobQueue.key, deployJobKind(kind, targetId)))
		.run();
}

/**
 * Removes automatic deploys of a target that is being deleted: the GitHub webhook when the panel
 * added one (best effort: an unreachable GitHub does not stop the delete), then the row.
 */
export async function dropHook(
	kind: DeployTarget,
	targetId: string,
	source: AppSource | null
): Promise<void> {
	await removeFromGitHub(kind, targetId, source).catch((err: unknown) =>
		log.warn({ err, target: `${kind}:${targetId}` }, 'GitHub webhook not removed')
	);
	disableHook(kind, targetId);
}

function record(id: string, result: HookResult, commit: string | null, db: Db = getDb()): void {
	db.update(deployHook)
		.set({ lastAt: new Date().toISOString(), lastResult: result, lastCommit: commit })
		.where(eq(deployHook.id, id))
		.run();
}

// ---- GitHub --------------------------------------------------------------------------------------

/** The source of a target, or null when it has none (archive-only site). */
export function targetSource(kind: DeployTarget, targetId: string): AppSource | null {
	if (kind === 'app') {
		const row = getApp(targetId);
		return row ? appSource(row) : null;
	}
	const row = getSite(targetId);
	return row ? siteSource(row) : null;
}

/** The repository and its server when the source was picked from a connected account. */
function hostedRepo(source: AppSource | null): { repo: string; on: HostRef } | null {
	if (source?.kind !== 'git' || !source.accountId || !source.repo) return null;
	const account = getGitAccount(source.accountId);
	return account ? { repo: source.repo, on: hostRef(account) } : null;
}

export const canInstallOnGitHub = (kind: DeployTarget, targetId: string): boolean =>
	hostedRepo(targetSource(kind, targetId)) !== null;

/** Adds the webhook to the GitHub repository with the hook's URL and secret. */
export async function installOnGitHub(
	kind: DeployTarget,
	targetId: string,
	origin: string,
	db: Db = getDb()
): Promise<void> {
	const row = getHookFor(kind, targetId, db);
	if (!row) throw new Error('automatic deploy is off');
	const gh = hostedRepo(targetSource(kind, targetId));
	if (!gh) throw new Error('the source was not picked from an account');
	if (row.githubHookId !== null) await deletePushHook(gh.on, gh.repo, row.githubHookId);
	const id = await createPushHook(gh.on, gh.repo, {
		url: origin + hookPath(row.id),
		secret: hookSecret(row)
	});
	db.update(deployHook).set({ githubHookId: id }).where(eq(deployHook.id, row.id)).run();
}

/** Removes the webhook the panel added on GitHub; a missing account or hook is not an error. */
export async function removeFromGitHub(
	kind: DeployTarget,
	targetId: string,
	source: AppSource | null = targetSource(kind, targetId),
	db: Db = getDb()
): Promise<void> {
	const row = getHookFor(kind, targetId, db);
	if (row?.githubHookId == null) return;
	const gh = hostedRepo(source);
	if (gh) await deletePushHook(gh.on, gh.repo, row.githubHookId);
	db.update(deployHook).set({ githubHookId: null }).where(eq(deployHook.id, row.id)).run();
}

/**
 * The source of a target moves to another repository: the webhook the panel added to the old one
 * goes with it. When GitHub does not take it away the old repository goes on calling the panel,
 * and nobody was told: returned as a warning that names the repository. The
 * number of the webhook is forgotten either way: it is one of the old repository and would be
 * looked for in the new one at the next removal.
 */
export async function leaveRepository(
	kind: DeployTarget,
	targetId: string,
	before: AppSource,
	db: Db = getDb(),
	remove: typeof removeFromGitHub = removeFromGitHub
): Promise<string | null> {
	try {
		await remove(kind, targetId, before, db);
		return null;
	} catch (err) {
		const url = before.kind === 'git' ? before.url : '';
		log.warn(
			{ err: errMessage(err), target: `${kind}:${targetId}`, url },
			'GitHub webhook of the old repository not removed'
		);
		const row = getHookFor(kind, targetId, db);
		if (row)
			db.update(deployHook).set({ githubHookId: null }).where(eq(deployHook.id, row.id)).run();
		return m.sites_source_old_hook({ url, reason: errText(err) });
	}
}

// ---- verification (pure) -------------------------------------------------------------------------

function sameHex(expected: Buffer, given: string): boolean {
	if (!/^[0-9a-f]+$/i.test(given)) return false;
	const got = Buffer.from(given, 'hex');
	return got.length === expected.length && timingSafeEqual(got, expected);
}

/**
 * Whether the request was signed with the secret: GitHub `X-Hub-Signature-256: sha256=<hex>`,
 * Gitea/Forgejo/Gogs `X-Gitea-Signature: <hex>`, GitLab `X-Gitlab-Token: <secret>`.
 */
export function verifySignature(body: Buffer, secret: string, headers: Headers): boolean {
	const mac = createHmac('sha256', secret).update(body).digest();
	const hub = headers.get('x-hub-signature-256');
	if (hub !== null) return hub.startsWith('sha256=') && sameHex(mac, hub.slice(7));
	const gitea = headers.get('x-gitea-signature') ?? headers.get('x-gogs-signature');
	if (gitea !== null) return sameHex(mac, gitea);
	const token = headers.get('x-gitlab-token');
	if (token !== null) {
		// hashed first so the comparison takes the same time whatever the length
		const a = createHash('sha256').update(token).digest();
		const b = createHash('sha256').update(secret).digest();
		return timingSafeEqual(a, b);
	}
	return false;
}

const pushSchema = z.object({
	ref: z.string().max(300),
	after: z.string().regex(/^[0-9a-f]{40,64}$/),
	deleted: z.boolean().optional()
});

export type HookEvent =
	| { kind: 'ping' }
	| { kind: 'push'; branch: string | null; commit: string; deleted: boolean }
	| { kind: 'other'; name: string };

/** The event a request carries, from the provider's event header and the JSON (or form) body. */
export function parseEvent(headers: Headers, body: Buffer): HookEvent {
	const name = (
		headers.get('x-github-event') ??
		headers.get('x-gitea-event') ??
		headers.get('x-gogs-event') ??
		headers.get('x-gitlab-event') ??
		''
	).toLowerCase();
	if (name === 'ping') return { kind: 'ping' };
	if (name !== 'push' && name !== 'push hook') return { kind: 'other', name: name || 'unknown' };
	const type = headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
	let text = body.toString('utf8');
	// GitHub's "application/x-www-form-urlencoded" content type sends the JSON as `payload=`
	if (type === 'application/x-www-form-urlencoded')
		text = new URLSearchParams(text).get('payload') ?? '';
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return { kind: 'other', name: 'invalid' };
	}
	const parsed = pushSchema.safeParse(json);
	if (!parsed.success) return { kind: 'other', name: 'invalid' };
	const { ref, after, deleted } = parsed.data;
	const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
	return { kind: 'push', branch, commit: after, deleted: deleted === true || /^0+$/.test(after) };
}

// ---- receiving -----------------------------------------------------------------------------------

/** Wrong signatures per address: ten in ten minutes lock the address out for ten minutes. */
const badSignatures = new RateLimiter(10, 10 * 60_000, 10 * 60_000);
/**
 * Pushes per hook that would start a deploy: a runaway sender cannot start deploys without end.
 * Pings, other events and other branches are not counted: in a busy repository they used up the
 * limit, the push of the watched branch was refused and its host does not send it again.
 * A push over the limit is not lost either: it waits in the queue (`holdPush`).
 */
const perHook = new RateLimiter(30, 60_000);

/** A push that arrives while its target deploys waits here (in the database) for that deploy. */
const QUEUE_HANDLER = 'deploy-hook';
const queuedTarget = z.object({ kind: z.enum(['app', 'site']), targetId: z.string().max(200) });

registerQueueHandler(
	QUEUE_HANDLER,
	queuedTarget,
	({ kind, targetId }) => {
		// the hook may have been switched off while the push waited
		if (!getHookFor(kind, targetId)) return 'gone';
		return start(kind, targetId) === 'started' ? 'started' : 'wait';
	},
	onPushGivenUp
);

function start(kind: DeployTarget, targetId: string): 'started' | 'queued' {
	const jobKind = deployJobKind(kind, targetId);
	const wait = (): 'queued' => {
		enqueue(jobKind, QUEUE_HANDLER, { kind, targetId });
		return 'queued';
	};
	if (runningJob(jobKind)) return wait();
	try {
		startDeploy(kind, targetId, { kind: 'git', actor: HOOK_ACTOR });
		return 'started';
	} catch (err) {
		if (!(err instanceof JobConflictError)) throw err;
		return wait();
	}
}

/** The entry of a push in the queue, from which it is started also after a restart of the panel. */
export const notePush = (kind: DeployTarget, targetId: string, db: Db): boolean =>
	enqueue(deployJobKind(kind, targetId), QUEUE_HANDLER, { kind, targetId }, db);

/**
 * A push goes into the queue before anything starts, and stays there until the deploy it started
 * ends: a stop of the panel in between leaves it to be deployed at the next boot, never lost.
 */
function queuePush(kind: DeployTarget, targetId: string, db: Db): 'started' | 'queued' {
	const key = deployJobKind(kind, targetId);
	notePush(kind, targetId, db);
	const row = db
		.select({ status: jobQueue.status })
		.from(jobQueue)
		.where(eq(jobQueue.key, key))
		.get();
	// running (marked again) or being started: it runs when the current deploy ends
	if (row?.status !== 'waiting') return 'queued';
	return startQueued(key, db) ? 'started' : 'queued';
}

/**
 * A push over the limit: noted in the queue, where a target has one entry however many pushes
 * came, and started when the limit opens again (or by the end of the deploy that runs now).
 */
function holdPush(kind: DeployTarget, targetId: string, waitSeconds: number, db: Db): 'queued' {
	const key = deployJobKind(kind, targetId);
	notePush(kind, targetId, db);
	if (!heldPushes.has(key)) {
		const timer = setTimeout(() => {
			heldPushes.delete(key);
			const row = db
				.select({ status: jobQueue.status })
				.from(jobQueue)
				.where(eq(jobQueue.key, key))
				.get();
			if (row?.status === 'waiting') startQueued(key, db);
		}, waitSeconds * 1000);
		timer.unref();
		heldPushes.set(key, timer);
	}
	return 'queued';
}
const heldPushes = new Map<string, ReturnType<typeof setTimeout>>();

// a deploy's queue entry goes when it ends; a push that came meanwhile starts the next one (the
// newest commit is taken then)
jobHooks.finished.push((job) => {
	if (job.kind.startsWith('deploy:')) finishQueued(job.kind);
});

export type HookReply = { status: number; body: Record<string, unknown> };

/** Puts a push into the line and notes it, whether its call came or the panel found it later. */
export function takePush(
	row: DeployHookRow,
	commit: string,
	ip: string | undefined,
	db: Db
): 'started' | 'queued' {
	const { targetKind: kind, targetId } = row;
	const over = perHook.blockedFor(row.id);
	if (over === 0) perHook.fail(row.id);
	const result = over > 0 ? holdPush(kind, targetId, over, db) : queuePush(kind, targetId, db);
	record(row.id, result, commit, db);
	audit(HOOK_ACTOR, `deploy.auto.${result}`, `${kind}:${targetId}`, { commit }, ip, db);
	return result;
}

/** Handles one call to `/hooks/deploy/<id>`. */
export function receiveHook(
	id: string,
	headers: Headers,
	body: Buffer,
	ip: string,
	db: Db = getDb()
): HookReply {
	const wait = badSignatures.blockedFor(ip);
	if (wait > 0)
		return { status: 429, body: { error: 'too many failed attempts', retryAfter: wait } };
	const row = getHook(id, db);
	// an unknown id answers like a bad signature, so ids cannot be probed
	if (!row || !verifySignature(body, hookSecret(row), headers)) {
		badSignatures.fail(ip);
		return { status: 401, body: { error: 'invalid signature' } };
	}

	const event = parseEvent(headers, body);
	if (event.kind === 'ping') {
		record(row.id, 'ignored', null, db);
		return { status: 200, body: { result: 'pong' } };
	}
	if (event.kind === 'other')
		return { status: 202, body: { result: 'ignored', event: event.name } };

	const kind = row.targetKind;
	const source = targetSource(kind, row.targetId);
	if (source?.kind !== 'git') {
		record(row.id, 'refused', event.commit, db);
		return { status: 409, body: { result: 'refused', error: 'the target has no git source' } };
	}
	if (event.deleted || event.branch !== source.branch) {
		record(row.id, 'ignored', event.commit, db);
		return { status: 202, body: { result: 'ignored', branch: event.branch } };
	}
	const jobKind = deployJobKind(kind, row.targetId);
	if (!runningJob(jobKind) && liveCommit(row.targetId, kind, db) === event.commit) {
		record(row.id, 'skipped', event.commit, db);
		return { status: 202, body: { result: 'skipped', reason: 'already deployed' } };
	}
	const result = takePush(row, event.commit, ip, db);
	return { status: 202, body: { result } };
}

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
	const wait = badSignatures.blockedFor(ip);
	if (wait > 0)
		return { status: 429, body: { error: 'too many failed attempts', retryAfter: wait } };
	if (!getHook(id, db)) {
		// answers like a bad signature, and like one only after the whole body came, so ids cannot
		// be probed; none of the body is kept
		if ((await readCapped(request, HOOK_BODY_CAP, false)) === null) return large;
		badSignatures.fail(ip);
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
