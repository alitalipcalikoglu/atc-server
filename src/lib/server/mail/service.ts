// The mail server as a whole: set up, switched on and off, removed. It is one Compose stack of the
// panel's own (docker-mailserver); without it nothing of this runs, listens or is scheduled.
import { fake } from '#lib/server/fake.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { portListening } from '#lib/server/host/host-ports.js';
import { follow, runningJob, startJob, type Job } from '#lib/server/platform/jobs.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import {
	createStack,
	deleteStack,
	dropStack,
	stackJob,
	STACKS_DIR,
	updateStack,
	type StackRow
} from '#lib/server/docker/stacks.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import { MAIL_PORTS, type MailState } from '#lib/mail.js';
import * as m from '#lib/paraglide/messages.js';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { removeMailDns } from './dns.js';
import { forgetRemoval, undoRemoval } from './dns-undo.js';
import { localMail } from './local-mail.js';
import { mailCompose, mailFiles, START_FILES } from './files.js';
import {
	changeMail,
	forgetMail,
	getMail,
	listAccounts,
	listDomains,
	mailRows,
	setUpMail
} from './store.js';
import { holdMail, inMailTurn, inMailTurnOrNot, MAIL_JOB, refuseHeldMail } from './turn.js';

export const mailWorkRunning = (): Job | undefined => runningJob(MAIL_JOB);

/** How long a start waits for the certificate of a name Caddy was just told of. */
export const certWait = { ms: 60_000, everyMs: 3000 };

export async function busyMailPorts(): Promise<number[]> {
	// the browser tests have no ports: their server's own Postfix stands for one
	if (fake()) return (await localMail()).length ? [25] : [];
	const busy = await Promise.all(MAIL_PORTS.map(portListening));
	return MAIL_PORTS.filter((_, i) => busy[i]);
}

export function mailState(
	enabled: boolean,
	containers: readonly Pick<DockerContainer, 'composeProject' | 'state' | 'status'>[] | null
): MailState {
	if (!enabled) return 'off';
	if (!containers) return 'unknown';
	const c = containers.find((x) => x.composeProject === MAIL_STACK);
	if (c?.state !== 'running') return 'stopped';
	if (c.status.includes('(unhealthy)')) return 'unhealthy';
	return c.status.includes('health: starting') ? 'starting' : 'running';
}

/** Whether the mail server is up and its health check has passed. */
export const mailRuns = (containers: Parameters<typeof mailState>[1]): boolean =>
	mailState(true, containers) === 'running';

const stackRow = (db: Db): StackRow | undefined =>
	db.select().from(stack).where(eq(stack.name, MAIL_STACK)).get();

function composeNow(db: Db): string {
	const s = getMail(db);
	const main = listDomains(db)[0];
	if (!s || !main || !listAccounts(db).length) throw new Error(m.mail_error_no_account());
	return mailCompose({
		hostname: s.hostname,
		domain: main.domain,
		timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
	});
}

/** Tells whether the container runs with what this version of the panel would start it with. */
export const runStamp = (db: Db): string =>
	createHash('sha256')
		.update(composeNow(db) + JSON.stringify(START_FILES))
		.digest('hex')
		.slice(0, 32);

export const configDir = (): string => `${STACKS_DIR()}/${MAIL_STACK}/config`;

/** Writes the files the mail server reads; it takes them up by itself within seconds. */
export async function writeMailFiles(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	const rows = await mailRows(db);
	const dir = configDir();
	// `x` for everyone: the services of the container reach their own files through them
	for (const d of ['', '/rspamd', '/rspamd/dkim', '/rspamd/override.d'])
		await via
			.call('fs.mkdir', { path: `${dir}${d}`, mode: 0o751 }, { timeoutMs: 20_000 })
			.catch(() => {
				// there already; a folder that is really missing fails the write below
			});
	for (const [name, { content, mode }] of Object.entries(mailFiles(rows)))
		await via.call(
			'fs.write',
			// the container writes there too: a link in place of a folder took root's file elsewhere
			{ path: `${dir}/${name}`, content, encoding: 'utf8', mode, createOnly: false, below: dir },
			{ timeoutMs: 20_000 }
		);
}

/**
 * Brings the certificate Caddy has for the mail server's name; hourly, and at every start. In a turn:
 * a restore that began meanwhile had its files and its setting changed by it.
 */
export async function syncMailCert(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	let otherPolicy = false;
	await inMailTurnOrNot(async () => {
		const s = getMail(db);
		if (!s?.enabled) return;
		const { source, notAfter } = await via.call(
			'mail.cert.sync',
			{ dir: `${STACKS_DIR()}/${MAIL_STACK}`, domain: s.hostname },
			{ timeoutMs: 60_000 }
		);
		if (source === s.cert?.source && notAfter === s.cert.notAfter) return;
		changeMail({ cert: { source, notAfter } }, db);
		// the encryption policy Caddy publishes asks for more once the certificate is an authority's
		otherPolicy = source !== s.cert?.source && listDomains(db).some((d) => d.mtaSts);
	});
	if (otherPolicy) await tellCaddy(db);
}

/** What is saved stands: a configuration Caddy did not take is loaded as soon as it does. */
const tellCaddy = (db: Db): Promise<unknown> =>
	applyCaddy(db).catch((err: unknown) => caddyLater(err, () => applyCaddy(db)));

async function start(row: StackRow, emit: (l: string) => void, db: Db, via: AgentLike) {
	await inMailTurn(() => writeMailFiles(db, via));
	emit(m.mail_step_cert({ host: getMail(db)?.hostname ?? '' }));
	// a name whose certificate cannot be had must not keep the mail server from starting
	await tellCaddy(db);
	await syncMailCert(db, via);
	const until = performance.now() + certWait.ms;
	while (getMail(db)?.cert?.source === 'self' && performance.now() < until) {
		await sleep(certWait.everyMs);
		await syncMailCert(db, via);
	}
	if (getMail(db)?.cert?.source === 'self') emit(m.mail_step_cert_self());
	await follow(stackJob(row, 'up', { via }), emit);
	changeMail({ started: runStamp(db) }, db);
}

const work = (run: (emit: (l: string) => void) => Promise<unknown>): Job => {
	refuseHeldMail();
	return startJob(
		MAIL_JOB,
		async (emit) => {
			await run(emit);
			return { ok: true };
		},
		{ exclusive: true }
	);
};

/**
 * Makes the mail server and starts it; what could not be made is taken back before this throws. All
 * of it in one turn: a second set-up finds the first one's setting and touches nothing of it.
 */
export const installMail = (
	input: Parameters<typeof setUpMail>[0],
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<Job> =>
	inMailTurn(async () => {
		if (mailWorkRunning()) throw new Error(m.mail_error_busy());
		const takeBack = await setUpMail(input, db);
		let row: StackRow | undefined;
		try {
			row = await createStack(MAIL_STACK, composeNow(db), undefined, via);
			const made = row;
			return work((emit) => start(made, emit, db, via));
		} catch (e) {
			try {
				if (row) await dropStack(row, via);
			} finally {
				takeBack();
			}
			throw e;
		}
	});

export function switchMail(on: boolean, db: Db = getDb(), via: AgentLike = agent): Job {
	const row = stackRow(db);
	if (!row) throw new Error(m.mail_error_none());
	return work(async (emit) => {
		if (on) {
			changeMail({ enabled: true }, db);
			// the file of this version of the panel: it may bring a newer mail server
			await updateStack(row, composeNow(db), undefined, via);
			await start(row, emit, db, via);
			return;
		}
		await follow(stackJob(row, 'down', { via }), emit);
		changeMail({ enabled: false }, db);
		await tellCaddy(db);
	});
}

/**
 * Removes the mail server; the mailboxes and their mail only with `data`, its DNS records only with
 * the stamp of the list the owner saw. The records go first: when the DNS provider refuses, the mail
 * server is still there to try again with. When it cannot be removed, they come back.
 */
export function removeMail(
	{ data, dns }: { data: boolean; dns: string | null },
	db: Db = getDb(),
	via: AgentLike = agent
): Job {
	const row = stackRow(db);
	return work(async (emit) => {
		// Nothing writes into the folder or the mail while they go: the hourly certificate made the
		// folder anew, and an edit its files
		await holdMail(async () => {
			if (dns !== null)
				for (const c of await removeMailDns(dns, db, emit))
					emit(m.mail_remove_dns_done({ record: `${c.type} ${c.name}` }));
			try {
				if (row) await follow(deleteStack(row, data, { via, ours: ['config'] }), emit);
			} catch (e) {
				// it is still there: without its records nobody would find it
				if (dns !== null) await undoRemoval(db, emit).catch(() => undefined);
				throw e;
			}
			forgetMail(data, db);
			forgetRemoval(db);
		}, true);
		await tellCaddy(db);
	});
}
