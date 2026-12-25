// Domains, mailboxes and aliases of the mail server: each change is kept in the panel and written to
// the files of the mail server, which takes them up without a restart.
import { eq } from 'drizzle-orm';
import { fake } from '#lib/server/fake.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain } from '#lib/server/db/schema.js';
import { errMessage, errText } from '#lib/server/error-text.js';
import { follow } from '#lib/server/jobs.js';
import { log } from '#lib/server/log.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import { hashPassword } from '#lib/server/security/password.js';
import { MAIL_STACK } from '#lib/docker.js';
import { mailDomainOf } from '#lib/mail.js';
import * as m from '#lib/paraglide/messages.js';
import { dkimFile } from './files.js';
import { configDir, mailWorkRunning, runStamp, switchMail, writeMailFiles } from './service.js';
import {
	changeMail,
	getMail,
	keepMailRows,
	listAccounts,
	listDomains,
	type MailSettings
} from './store.js';

const inTurn = oneAtATime();
const now = (): string => new Date().toISOString();

/** Makes the change and writes the files; when they cannot be written the change is taken back. */
const change = (db: Db, via: AgentLike, work: () => void): Promise<void> =>
	inTurn(async () => {
		const putBack = keepMailRows(db);
		work();
		// switched off: the files are written when it is switched on again
		if (!getMail(db)?.enabled) return;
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
	});

let written = false;
/**
 * Once per run of the panel: a newer version of it may write something else into the files. What
 * the container reads only at its start restarts it; other servers try again meanwhile.
 */
export async function refreshMail(
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<{ jobId?: string }> {
	const s = getMail(db);
	if (written || !s?.enabled || !listAccounts(db).length || mailWorkRunning()) return {};
	if (s.started !== runStamp(db)) {
		const { id } = switchMail(true, db, via);
		written = true;
		return { jobId: id };
	}
	await change(db, via, () => undefined);
	written = true;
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
		() => void db.delete(mailDomain).where(eq(mailDomain.domain, domain)).run()
	);
	if (!fake())
		await via
			.call(
				'fs.delete',
				{ paths: [`${configDir()}/${dkimFile(domain)}`], recursive: false },
				{ timeoutMs: 20_000 }
			)
			.catch((e: unknown) => log.warn({ err: errMessage(e) }, 'a DKIM key was left behind'));
	// the notices of the mail server are written to the first domain, which is in its environment
	return main === domain && getMail(db)?.enabled ? { jobId: switchMail(true, db, via).id } : {};
}

export async function addAccount(
	a: { address: string; password: string; quotaMb: number | null },
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<void> {
	const passwordHash = await hashPassword(a.password);
	await change(
		db,
		via,
		() =>
			void db
				.insert(mailAccount)
				.values({
					address: a.address,
					domain: mailDomainOf(a.address),
					passwordHash,
					quotaMb: a.quotaMb,
					createdAt: now()
				})
				.run()
	);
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

/** Removes the mailbox with its mail; a warning when the mail could not be deleted. */
export async function removeAccount(
	address: string,
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<{ warning?: string }> {
	await change(
		db,
		via,
		() => void db.delete(mailAccount).where(eq(mailAccount.address, address)).run()
	);
	try {
		await removeBox(address, via);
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
		const target = targets.join(',');
		db.insert(mailAlias)
			.values({ source, domain: mailDomainOf(source), target, createdAt: now() })
			.onConflictDoUpdate({ target: mailAlias.source, set: { target } })
			.run();
	});

export const removeAlias = (source: string, db: Db = getDb(), via: AgentLike = agent) =>
	change(db, via, () => void db.delete(mailAlias).where(eq(mailAlias.source, source)).run());
