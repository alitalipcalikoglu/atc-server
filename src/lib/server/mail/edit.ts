// Domains, mailboxes and aliases of the mail server: each change is kept in the panel and written to
// the files of the mail server, which takes them up without a restart.
import { eq } from 'drizzle-orm';
import { fake } from '#lib/server/fake.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain } from '#lib/server/db/schema.js';
import { errMessage, errText } from '#lib/server/platform/error-text.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { hashPassword } from '#lib/server/security/password.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import { mailDomainOf } from '#lib/mail.js';
import * as m from '#lib/paraglide/messages.js';
import { dkimFile } from './files.js';
import { configDir, mailWorkRunning, runStamp, switchMail, writeMailFiles } from './service.js';
import {
	boxesLeft,
	changeMail,
	changeMailRows,
	getMail,
	listAccounts,
	listAliases,
	listDomains,
	noteBoxLeft,
	type MailSettings
} from './store.js';
import { besideMail, inMailTurn, mailHeld } from './turn.js';

const now = (): string => new Date().toISOString();

/**
 * Makes the change and writes the files; when they cannot be written the change is taken back.
 * `after`: what belongs to the change once it stands, before the next one begins.
 */
const change = (
	db: Db,
	via: AgentLike,
	work: () => void,
	after?: () => Promise<void>
): Promise<void> =>
	inMailTurn(async () => {
		// removed while this waited for its turn
		if (!getMail(db)) throw new Error(m.mail_error_none());
		const putBack = changeMailRows(db, work);
		// switched off: the files are written when it is switched on again
		if (getMail(db)?.enabled)
			try {
				await writeMailFiles(db, via);
			} catch (err) {
				putBack();
				// a part of the files may carry the change already
				await writeMailFiles(db, via).catch((e: unknown) =>
					log.warn({ err: errMessage(e) }, 'the files of the mail server could not be put back')
				);
				throw err;
			}
		await after?.();
	});

/** Hours to the next try after so many failed ones; the last one repeats. */
const REFRESH_WAITS = [0, 3, 12, 24];
/** How far the writing after a start of the panel is; tests begin it anew. */
export const filesRefresh = {
	done: false,
	job: null as Pick<Job, 'status'> | null,
	fails: 0,
	notBefore: 0
};
/**
 * Once per run of the panel: a newer version of it may write something else into the files. What
 * the container reads only at its start restarts it; other servers try again meanwhile. Done when
 * the job ended well: one that failed is tried again, ever more seldom (review 2026-12-26: it
 * counted as done from its beginning, and the old container ran on until the next panel start).
 */
export async function refreshMail(
	db: Db = getDb(),
	via: AgentLike = agent,
	now = Date.now()
): Promise<{ jobId?: string }> {
	const s = getMail(db);
	const r = filesRefresh;
	if (r.done || !s?.enabled || !listAccounts(db).length || mailWorkRunning() || mailHeld())
		return {};
	if (r.job?.status === 'failed')
		r.notBefore = now + REFRESH_WAITS[Math.min(r.fails++, REFRESH_WAITS.length - 1)] * 3_600_000;
	r.job = null;
	if (now < r.notBefore) return {};
	if (s.started !== runStamp(db)) {
		const job = switchMail(true, db, via);
		r.job = job;
		return { jobId: job.id };
	}
	await change(db, via, () => undefined);
	r.done = true;
	return {};
}

/** The mail server follows records that were changed in the database: a restore put some back. */
export async function followMailRows(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	const s = getMail(db);
	if (!s?.enabled || !listAccounts(db).length) return;
	if (s.started === runStamp(db)) await change(db, via, () => undefined);
	else await follow(switchMail(true, db, via), () => undefined);
}

/** Sends through this service from now on; null: straight to the receiving servers. */
export const setRelay = (
	relay: MailSettings['relay'],
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<void> => change(db, via, () => changeMail({ relay }, db));

export const addDomain = (domain: string, db: Db = getDb(), via: AgentLike = agent) =>
	change(db, via, () => void db.insert(mailDomain).values({ domain, createdAt: now() }).run());

/** Its mailboxes and aliases are gone before. A job id when the mail server has to start again. */
export async function removeDomain(
	domain: string,
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<{ jobId?: string }> {
	const main = listDomains(db)[0]?.domain;
	await change(
		db,
		via,
		() => void db.delete(mailDomain).where(eq(mailDomain.domain, domain)).run(),
		// in the same turn: the same domain added again has a new key in this file
		async () => {
			if (fake()) return;
			await via
				.call(
					'fs.delete',
					{ paths: [`${configDir()}/${dkimFile(domain)}`], recursive: false },
					{ timeoutMs: 20_000 }
				)
				.catch((e: unknown) => log.warn({ err: errMessage(e) }, 'a DKIM key was left behind'));
		}
	);
	// the notices of the mail server are written to the first domain, which is in its environment
	return main === domain && getMail(db)?.enabled ? { jobId: switchMail(true, db, via).id } : {};
}

export async function addAccount(
	a: { address: string; password: string; quotaMb: number | null },
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<void> {
	const passwordHash = await hashPassword(a.password);
	await change(db, via, () => {
		// looked at in the turn: the form saw the records as they were before it
		if (boxesLeft(db).includes(a.address))
			throw new Error(m.mail_error_address_removing({ address: a.address }));
		if (listAliases(db).some((x) => x.source === a.address))
			throw new Error(m.mail_error_address_alias({ address: a.address }));
		db.insert(mailAccount)
			.values({
				address: a.address,
				domain: mailDomainOf(a.address),
				passwordHash,
				quotaMb: a.quotaMb,
				createdAt: now()
			})
			.run();
	});
}

export async function setAccountPassword(
	address: string,
	password: string,
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<void> {
	const passwordHash = await hashPassword(password);
	await change(
		db,
		via,
		() =>
			void db
				.update(mailAccount)
				.set({ passwordHash })
				.where(eq(mailAccount.address, address))
				.run()
	);
}

export const setAccountQuota = (
	address: string,
	quotaMb: number | null,
	db: Db = getDb(),
	via: AgentLike = agent
) =>
	change(
		db,
		via,
		() => void db.update(mailAccount).set({ quotaMb }).where(eq(mailAccount.address, address)).run()
	);

/** Deletes the mail of a mailbox: a new mailbox of the same address must not open with it. */
async function removeBox(address: string, via: AgentLike): Promise<void> {
	if (fake()) return;
	const { volumes } = await via.call('docker.volumes', {}, { timeoutMs: 30_000 });
	const root = volumes.find((v) => v.name === `${MAIL_STACK}_mail-data`)?.mountpoint;
	if (!root) return;
	const domain = mailDomainOf(address);
	const box = `${root}/${domain}/${address.slice(0, -domain.length - 1)}`;
	const { paths } = await via.call('fs.realpath', { paths: [box] }, { timeoutMs: 20_000 });
	// the container writes there: a link it made must not lead the deletion elsewhere
	if (paths[0] !== box) throw new Error(`${box}: leads elsewhere`);
	await via
		.call('fs.delete', { paths: [box], recursive: true }, { timeoutMs: 10 * 60_000 })
		.catch((e: unknown) => {
			// no mail ever came to it
			if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
		});
}

const deleting = new Set<string>();
/** Deletes the mail of a removed mailbox; its address is free again only after that. */
async function finishRemoval(address: string, db: Db, via: AgentLike): Promise<void> {
	if (deleting.has(address)) return;
	deleting.add(address);
	try {
		// a restore waits for the deletion, and none begins while the restore is at work: it would
		// take the mail that was just put back (review 2026-12-26)
		await besideMail(async () => {
			// brought back meanwhile: its mail is its own again
			if (!listAccounts(db).some((a) => a.address === address)) await removeBox(address, via);
			noteBoxLeft(address, false, db);
		});
	} finally {
		deleting.delete(address);
	}
}

/** Hourly: the mail of removed mailboxes that could not be deleted, or whose deletion was cut. */
export async function finishRemovals(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	if (mailHeld()) return;
	for (const address of boxesLeft(db))
		await finishRemoval(address, db, via).catch((err: unknown) =>
			log.warn({ err: errMessage(err) }, 'the mail of a removed mailbox is still there')
		);
}

/**
 * Removes the mailbox with its mail; a warning when the mail could not be deleted. That it is to go
 * is kept with the removal itself: until then nobody gets a new mailbox of this address, which would
 * open with the old mail or lose its own to the late deletion (review 2026-12-26).
 */
export async function removeAccount(
	address: string,
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<{ warning?: string }> {
	let noted = false;
	try {
		await change(db, via, () => {
			// two removals at once: without a mailbox the mail server shuts itself down
			if (listAccounts(db).length === 1) throw new Error(m.mail_error_last_account());
			db.transaction((tx) => {
				noted = tx.delete(mailAccount).where(eq(mailAccount.address, address)).run().changes > 0;
				if (noted) noteBoxLeft(address, true, tx);
			});
		});
	} catch (err) {
		if (noted) noteBoxLeft(address, false, db);
		throw err;
	}
	if (!noted) return {};
	try {
		await finishRemoval(address, db, via);
		return {};
	} catch (err) {
		log.warn({ err: errMessage(err) }, 'the mail of a removed mailbox was left behind');
		return { warning: m.mail_account_mail_left({ address, reason: errText(err) }) };
	}
}

/** Adds an alias or gives the one there other targets. */
export const saveAlias = (
	source: string,
	targets: string[],
	db: Db = getDb(),
	via: AgentLike = agent
) =>
	change(db, via, () => {
		if (listAccounts(db).some((a) => a.address === source))
			throw new Error(m.mail_error_address_account({ address: source }));
		const target = targets.join(',');
		db.insert(mailAlias)
			.values({ source, domain: mailDomainOf(source), target, createdAt: now() })
			.onConflictDoUpdate({ target: mailAlias.source, set: { target } })
			.run();
	});

export const removeAlias = (source: string, db: Db = getDb(), via: AgentLike = agent) =>
	change(db, via, () => void db.delete(mailAlias).where(eq(mailAlias.source, source)).run());
