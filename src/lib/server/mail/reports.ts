// What receivers say about the mail of the domains here: their DMARC reports are collected from the
// mailbox they arrive in, kept for a month and summed up per domain and sender.
import { eq, inArray, lt } from 'drizzle-orm';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { mailReport } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { MAIL_REPORT_DAYS, MAIL_REPORTS_NAME, type MailReportsView } from '#lib/mail.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { reportIn, type DmarcRow } from './dmarc.js';
import { roleAliases } from './files.js';
import { getMail, listAccounts, listAliases, listDomains } from './store.js';

const SENDERS_SHOWN = 20;
/** A report is a few kilobytes; one answer of the agent has to stay under its limit of 1 MB. */
const MAIL_MAX = 300_000;
const BATCH_BYTES = 400_000;
const BATCH_MAILS = 20;
const OP = { timeoutMs: 45_000 };
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

type Listed = OpResult<'mail.reports'>['mails'][number];

/** The mailboxes here the reports about a domain come to; none when they go to another provider. */
function boxesOf(domain: string, db: Db): string[] {
	const address = `${MAIL_REPORTS_NAME}@${domain}`;
	const accounts = listAccounts(db);
	const aliases = listAliases(db);
	const all = [...aliases, ...roleAliases({ accounts, aliases, domains: [{ domain }] })];
	const targets = all.find((a) => a.source === address)?.target.split(',') ?? [address];
	return accounts.map((a) => a.address).filter((a) => targets.includes(a));
}

/** Mail of one folder at a time, no more than fits into one answer. */
export function batches(mails: readonly Listed[]): { folder: string; uids: number[] }[] {
	const out: { folder: string; uids: number[]; bytes: number }[] = [];
	for (const m of mails) {
		const last = out.findLast((b) => b.folder === m.folder);
		if (last && last.uids.length < BATCH_MAILS && last.bytes + m.size <= BATCH_BYTES) {
			last.uids.push(m.uid);
			last.bytes += m.size;
		} else out.push({ folder: m.folder, uids: [m.uid], bytes: m.size });
	}
	return out.map(({ folder, uids }) => ({ folder, uids }));
}

/**
 * Reports noted before 1.68.4 have the number of their mail as key. At the first look those whose
 * mail is there get its name, and the others a key no mail has: a number given anew matches none.
 */
function nameByMail(domain: string, box: string, names: ReadonlyMap<string, string>, db: Db): void {
	const all = db
		.select({ key: mailReport.key })
		.from(mailReport)
		.where(eq(mailReport.domain, domain))
		.all()
		.map((r) => r.key);
	const numbered = all.filter((k) => k.startsWith(`${box} `) && /^\S+ [0-9a-f]+ \d+$/.test(k));
	if (!numbered.length) return;
	const taken = new Set(all);
	db.transaction((tx) => {
		for (const key of numbered) {
			const name = names.get(key);
			const free = name !== undefined && !taken.has(name);
			if (free) taken.add(name);
			tx.update(mailReport)
				.set({ key: free ? name : `${key} gone` })
				.where(eq(mailReport.key, key))
				.run();
		}
	});
}

async function collectDomain(domain: string, box: string, db: Db, via: AgentLike): Promise<void> {
	const to = `${MAIL_REPORTS_NAME}@${domain}`;
	const { mails } = await via.call('mail.reports', { box, to, days: MAIL_REPORT_DAYS }, OP);
	// By the mail's own name: its number in a folder is given anew after a mailbox came back out of a
	// backup, and a new report was taken for one read before (review 2026-12-26).
	const keyOf = (m: Listed) => `${box} ${m.guid}`;
	nameByMail(domain, box, new Map(mails.map((x) => [`${box} ${x.folder} ${x.uid}`, keyOf(x)])), db);
	const known = new Set(
		db
			.select({ key: mailReport.key })
			.from(mailReport)
			.where(eq(mailReport.domain, domain))
			.all()
			.map((r) => r.key)
	);
	const fresh = mails.filter((x) => x.size <= MAIL_MAX && !known.has(keyOf(x)));
	for (const { folder, uids } of batches(fresh)) {
		const read = await via.call('mail.reports.read', { box, folder, uids }, OP);
		for (const { uid, text } of read.mails) {
			const mail = fresh.find((x) => x.folder === folder && x.uid === uid);
			if (!mail) continue;
			const r = reportIn(text, domain);
			// a mail without one is noted too, so it is not opened again every night
			db.insert(mailReport)
				.values({
					key: keyOf(mail),
					domain,
					org: r?.org ?? null,
					endedAt: r?.endedAt ?? null,
					rows: JSON.stringify(r?.rows ?? []),
					readAt: new Date().toISOString()
				})
				.onConflictDoNothing()
				.run();
		}
	}
}

/** Reads the reports that came since the last time. */
export async function collectReports(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	// older than what is looked through: such a mail is not found again
	db.delete(mailReport)
		.where(lt(mailReport.readAt, daysAgo(MAIL_REPORT_DAYS + 5)))
		.run();
	if (fake() || !getMail(db)?.enabled) return;
	for (const { domain } of listDomains(db))
		for (const box of boxesOf(domain, db)) await collectDomain(domain, box, db, via);
}

/** Per domain: how much mail receivers saw, how much of it was proven, and who sent the rest. */
export function mailReports(v4: string | null, db: Db = getDb()): MailReportsView[] {
	const domains = listDomains(db).map((d) => d.domain);
	if (!domains.length) return [];
	const since = daysAgo(MAIL_REPORT_DAYS);
	const reports = db
		.select()
		.from(mailReport)
		.where(inArray(mailReport.domain, domains))
		.all()
		.filter((r) => r.endedAt !== null && r.endedAt >= since);
	return domains.map((domain) => {
		const own = reports.filter((r) => r.domain === domain);
		const senders = new Map<string, { ip: string; passed: number; failed: number }>();
		for (const row of own.flatMap((r) => JSON.parse(r.rows) as DmarcRow[])) {
			const s = senders.get(row.ip) ?? { ip: row.ip, passed: 0, failed: 0 };
			s[row.pass ? 'passed' : 'failed'] += row.count;
			senders.set(row.ip, s);
		}
		const all = [...senders.values()];
		const sum = (k: 'passed' | 'failed') => all.reduce((n, s) => n + s[k], 0);
		return {
			domain,
			reports: own.length,
			orgs: [...new Set(own.flatMap((r) => r.org ?? []))].sort(),
			passed: sum('passed'),
			failed: sum('failed'),
			senders: all
				.sort((a, b) => b.failed - a.failed || b.passed - a.passed)
				.slice(0, SENDERS_SHOWN)
				.map((s) => ({ ...s, own: s.ip === v4 }))
		};
	});
}
