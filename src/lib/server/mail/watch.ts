// The mail server watched: is it running, does its certificate hold, is a mailbox filling up, does
// a mailbox send more than a person does. And the addresses its guard shut out.
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { runSteps } from '#lib/server/platform/steps.js';
import { Cached } from '#lib/server/platform/cache.js';
import type { Db } from '#lib/server/db/index.js';
import { getDb } from '#lib/server/db/index.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { fire, resolveMissing } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import type { MailState } from '#lib/mail.js';
import { QUEUE_STUCK_HOURS } from '#lib/shared/agent/ops/mail.js';
import { mailState, mailWorkRunning } from './service.js';
import { roleAliases } from './files.js';
import { policyTurn } from './policy-watch.js';
import { mailHeld } from './turn.js';
import { getMail, listAccounts, listAliases, listDomains } from './store.js';

export const MAIL_FULL_PERCENT = 90;
/** Recipients of one mailbox in an hour: more than people write, few for a stolen password. */
export const MAIL_BURST = 200;
const CERT_DAYS = 7;
const ASK = { timeoutMs: 45_000 };

/** Bytes each mailbox holds. */
export async function boxSizes(via: AgentLike = agent): Promise<Map<string, number>> {
	const { boxes } = await via.call('mail.boxes', {}, ASK);
	return new Map(boxes.map((b) => [b.address, b.usedKb * 1024]));
}

const SIZES_TTL_MS = 60_000;
const sizes = new Cached<Map<string, number>, [addresses: string]>(
	'mail.sizes',
	['mail'],
	SIZES_TTL_MS,
	() => boxSizes()
);
/** The same for the page, a minute old at most; asked anew when the addresses are others. */
export const shownSizes = (addresses: readonly string[]): Promise<Map<string, number>> =>
	sizes.get([...addresses].sort().join(' '));

export const mailBans = async (via: AgentLike = agent): Promise<string[]> =>
	(await via.call('mail.bans', {}, ASK)).addresses;

export async function liftBan(address: string, via: AgentLike = agent): Promise<void> {
	await via.call('mail.unban', { address }, ASK);
}

type Deps = { db?: Db; now?: () => Date };
let badLooks = 0;

/** `state`: null while the mail server is being changed or Docker does not answer. */
export function evaluateMailServer(state: MailState | null, deps: Deps = {}): void {
	const s = getMail(deps.db ?? getDb());
	if (s?.enabled && (state === null || state === 'unknown')) return;
	const bad = s?.enabled && (state === 'stopped' || state === 'unhealthy');
	const up = !s?.enabled || state === 'running';
	// one that is starting says neither: what stopped again and again was never seen twice in a row
	if (bad) badLooks++;
	else if (up) badLooks = 0;
	const host = s?.hostname ?? '';
	// one look may fall into a restart
	if (bad && badLooks >= 2)
		fire(
			'mail.down',
			host,
			{
				severity: 'critical',
				title: say(state === 'stopped' ? 'mail_down' : 'mail_unhealthy', { host }),
				body: say(state === 'stopped' ? 'mail_down_body' : 'mail_unhealthy_body'),
				data: { host }
			},
			deps
		);
	// over only when it works: a container that is there again and answers nobody is no good news
	if (up)
		resolveMissing(
			'mail.down',
			[],
			(k) => say(s?.enabled ? 'mail_up' : 'mail_off', { host: k }),
			deps
		);

	const now = (deps.now ?? (() => new Date()))().getTime();
	const days = s?.cert ? Math.floor((Date.parse(s.cert.notAfter) - now) / 86_400_000) : Infinity;
	const ending = s?.enabled && days < CERT_DAYS ? [host] : [];
	if (ending.length)
		fire(
			'mail.cert',
			host,
			{
				severity: days < 2 ? 'critical' : 'warning',
				title: say('mail_cert_ends', { host, days: Math.max(0, days) }),
				body: say('mail_cert_ends_body'),
				data: { host, days }
			},
			deps
		);
	resolveMissing('mail.cert', ending, (k) => say('mail_cert_fresh', { host: k }), deps);
}

export function evaluateMailboxes(sizes: ReadonlyMap<string, number>, deps: Deps = {}): void {
	const full: string[] = [];
	for (const { address, quotaMb } of listAccounts(deps.db ?? getDb())) {
		if (!quotaMb) continue;
		const percent = Math.round(((sizes.get(address) ?? 0) / (quotaMb * 1024 * 1024)) * 100);
		if (percent < MAIL_FULL_PERCENT) continue;
		full.push(address);
		fire(
			'mail.full',
			address,
			{
				severity: percent >= 98 ? 'critical' : 'warning',
				title: say('mail_full', { address, percent }),
				body: say('mail_full_body'),
				data: { address, percent }
			},
			deps
		);
	}
	resolveMissing('mail.full', full, (k) => say('mail_full_ok', { address: k }), deps);
}

/**
 * Recipients per mailbox. The mail server lets the owner of a mailbox sign in with the name of an
 * alias too: counted apart, a stolen password could send under each name what one may.
 */
function perMailbox(senders: readonly { address: string; recipients: number }[], db: Db) {
	const accounts = listAccounts(db);
	const boxes = new Set(accounts.map((a) => a.address));
	const aliases = listAliases(db);
	const owners = new Map(
		[...aliases, ...roleAliases({ accounts, aliases, domains: listDomains(db) })].map((a) => [
			a.source,
			a.target.split(',').find((t) => boxes.has(t))
		])
	);
	const sums = new Map<string, number>();
	for (const { address, recipients } of senders) {
		const box = owners.get(address) ?? address;
		sums.set(box, (sums.get(box) ?? 0) + recipients);
	}
	return [...sums].map(([address, recipients]) => ({ address, recipients }));
}

export function evaluateSending(
	senders: readonly { address: string; recipients: number }[],
	deps: Deps = {}
): void {
	const many = perMailbox(senders, deps.db ?? getDb()).filter((s) => s.recipients >= MAIL_BURST);
	for (const { address, recipients } of many)
		fire(
			'mail.burst',
			address,
			{
				severity: 'critical',
				title: say('mail_burst', { address, count: recipients }),
				body: say('mail_burst_body'),
				data: { address, recipients }
			},
			deps
		);
	resolveMissing(
		'mail.burst',
		many.map((s) => s.address),
		(k) => say('mail_burst_over', { address: k }),
		deps
	);
}

/** Mails that wait for hours: one or two are a receiver's fault, more are this server's. */
export const MAIL_STUCK = 3;
/** A provider that closes port 25 or a relay that refuses: the server runs, and nothing arrives. */
export function evaluateQueue(stuck: number, deps: Deps = {}): void {
	const waiting = stuck >= MAIL_STUCK;
	if (waiting)
		fire(
			'mail.queue',
			'queue',
			{
				severity: 'warning',
				title: say('mail_queue', { count: stuck }),
				body: say('mail_queue_body', { hours: QUEUE_STUCK_HOURS }),
				data: { count: stuck }
			},
			deps
		);
	resolveMissing('mail.queue', waiting ? ['queue'] : [], () => say('mail_queue_ok'), deps);
}

/** Every ten minutes. A server without the mail server costs one look at a setting. */
export async function mailTurn(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	const s = getMail(db);
	const deps = { db };
	if (!mailHeld() && !mailWorkRunning()) await policyTurn(db);
	if (!s?.enabled) {
		evaluateMailServer('off', deps);
		evaluateMailboxes(new Map(), deps);
		evaluateQueue(0, deps);
		return evaluateSending([], deps);
	}
	const containers =
		mailWorkRunning() || mailHeld() ? null : await listContainers(true, false).catch(() => null);
	const state = containers && mailState(true, containers);
	evaluateMailServer(state, deps);
	// nothing can be asked of one that is not up: what is open stays
	if (state !== 'running') return;
	// each for itself: one that cannot be read kept the others from being looked at
	await runSteps({
		boxes: async () => evaluateMailboxes(await boxSizes(via), deps),
		sent: async () =>
			evaluateSending((await via.call('mail.sent', { minutes: 60 }, ASK)).senders, deps),
		queue: async () => evaluateQueue((await via.call('mail.queue', {}, ASK)).stuck ?? 0, deps)
	});
}
