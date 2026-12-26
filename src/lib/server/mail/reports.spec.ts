import { deflateRawSync, gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain, mailReport } from '#lib/server/db/schema.js';
import { setSetting } from '#lib/server/settings.js';
import { parseDmarc, reportIn, xmlIn } from './dmarc.js';
import { batches, collectReports, mailReports } from './reports.js';

const day = Math.floor(Date.now() / 1000) - 86_400;
const row = (ip: string, count: number, dkim: string, spf: string) =>
	`<record><row><source_ip>${ip}</source_ip><count>${count}</count><policy_evaluated>
	<disposition>none</disposition><dkim>${dkim}</dkim><spf>${spf}</spf></policy_evaluated></row></record>`;
const report = (rows: string, domain = 'x.test') => `<?xml version="1.0"?><feedback>
	<report_metadata><org_name>google.com</org_name><date_range><begin>${day - 86_400}</begin>
	<end>${day}</end></date_range></report_metadata>
	<policy_published><domain>${domain}</domain><p>none</p></policy_published>${rows}</feedback>`;
const XML = report(row('203.0.113.7', 5, 'pass', 'pass') + row('198.51.100.9', 2, 'fail', 'fail'));

function zip(name: string, text: string): Buffer {
	const data = deflateRawSync(text);
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(name.length, 26);
	const entry = Buffer.alloc(46);
	entry.writeUInt32LE(0x02014b50, 0);
	entry.writeUInt16LE(8, 10);
	entry.writeUInt32LE(data.length, 20);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt32LE(30 + name.length + data.length, 16);
	return Buffer.concat([local, Buffer.from(name), data, entry, Buffer.from(name), end]);
}
const wrapped = (b: Buffer) => b.toString('base64').replace(/(.{76})/g, '$1\r\n');
/** The whole mail is the archive, as Google sends it. */
const bare = (b: Buffer) =>
	`To: mailreports@x.test\r\nContent-Type: application/zip;\r\n\tname="r.zip"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapped(b)}`;
const attached = (b: Buffer) =>
	[
		'Content-Type: multipart/mixed; boundary="b=1"',
		'',
		'--b=1',
		'Content-Type: text/plain',
		'',
		'A report.',
		'--b=1',
		'Content-Type: application/gzip',
		'Content-Transfer-Encoding: base64',
		'',
		wrapped(b),
		'--b=1--'
	].join('\n');

describe('a DMARC report', () => {
	it('is read from a ZIP that is the whole mail and from a gzip attachment', () => {
		for (const mail of [bare(zip('r.xml', XML)), attached(gzipSync(XML))])
			expect(reportIn(mail, 'x.test')).toMatchObject({
				org: 'google.com',
				rows: [
					{ ip: '203.0.113.7', count: 5, pass: true },
					{ ip: '198.51.100.9', count: 2, pass: false }
				]
			});
	});
	it('counts for its own domain alone', () => {
		expect(reportIn(attached(gzipSync(report('', 'other.test'))), 'x.test')).toBeNull();
	});
	it('does not grow in memory: a small file that unpacks to more than a report is left', () => {
		expect(xmlIn(gzipSync(`<feedback>${' '.repeat(20 * 1024 * 1024)}`))).toBeNull();
	});
	it('takes no rows a stranger made up', () => {
		const bad = row('not-an-ip', 1, 'pass', 'pass') + row('203.0.113.7', -4, 'pass', 'pass');
		expect(parseDmarc(report(bad))?.rows).toEqual([]);
		expect(parseDmarc('<feedback></feedback>')).toBeNull();
		for (const junk of ['', 'no head', 'A: b\n\nPK\u0003\u0004', bare(Buffer.from('PK\x03\x04'))])
			expect(reportIn(junk, 'x.test')).toBeNull();
	});
});

describe('mail is asked for in pieces', () => {
	it('of one folder that fit into one answer', () => {
		const mail = (folder: string, uid: number, size: number) => ({
			folder,
			uid,
			guid: `${folder}${uid}`,
			size
		});
		expect(
			batches([mail('a', 1, 250_000), mail('a', 2, 250_000), mail('b', 1, 10), mail('a', 3, 10)])
		).toEqual([
			{ folder: 'a', uids: [1] },
			{ folder: 'a', uids: [2, 3] },
			{ folder: 'b', uids: [1] }
		]);
	});
});

describe('the reports of a domain', () => {
	let db: Db;
	const createdAt = '2026-01-01T00:00:00.000Z';
	const texts: Record<number, string> = {
		1: attached(gzipSync(XML)),
		2: 'Subject: hello\n\nno report',
		3: bare(zip('r.xml', XML))
	};
	const via = (host = 'here') => {
		const call = vi.fn((op: string, p: { uids: number[] }) =>
			Promise.resolve(
				op === 'mail.reports'
					? {
							mails: [1, 2, 3].map((uid) => ({
								folder: 'f',
								uid,
								guid: `${uid}.${host}`,
								size: 900
							}))
						}
					: { mails: p.uids.map((uid) => ({ uid, text: texts[uid] })) }
			)
		);
		return { call, agent: { call } as unknown as AgentLike };
	};
	beforeEach(() => {
		db = createDb(':memory:');
		runMigrations(db);
		setSetting('mail', { hostname: 'mail.x.test', enabled: true, cert: null }, db);
		db.insert(mailDomain).values({ domain: 'x.test', createdAt }).run();
		db.insert(mailAccount)
			.values({ address: 'a@x.test', domain: 'x.test', passwordHash: 'h', createdAt })
			.run();
	});
	it('are read once and summed up per sender, the unproven first', async () => {
		const a = via();
		await collectReports(db, a.agent);
		expect(a.call.mock.calls[0]).toEqual([
			'mail.reports',
			{ box: 'a@x.test', to: 'mailreports@x.test', days: 30 },
			expect.anything()
		]);
		expect(mailReports('203.0.113.7', db)).toEqual([
			{
				domain: 'x.test',
				reports: 2,
				orgs: ['google.com'],
				passed: 10,
				failed: 4,
				senders: [
					{ ip: '198.51.100.9', passed: 0, failed: 4, own: false },
					{ ip: '203.0.113.7', passed: 10, failed: 0, own: true }
				]
			}
		]);
		await collectReports(db, a.agent);
		expect(a.call.mock.calls.filter(([op]) => op === 'mail.reports.read')).toHaveLength(1);
	});
	it('are not looked for here when they go to another provider', async () => {
		db.insert(mailAlias)
			.values({
				source: 'mailreports@x.test',
				domain: 'x.test',
				target: 'me@else.test',
				createdAt
			})
			.run();
		const a = via();
		await collectReports(db, a.agent);
		expect(a.call).not.toHaveBeenCalled();
	});
	it('go with their domain and after their time', async () => {
		await collectReports(db, via().agent);
		db.update(mailReport).set({ readAt: createdAt }).run();
		await collectReports(db, { call: () => Promise.resolve({ mails: [] }) } as never);
		expect(db.select().from(mailReport).all()).toEqual([]);
	});

	it('are read when a restored mailbox gives their numbers anew', async () => {
		await collectReports(db, via().agent);
		const first = mailReports(null, db)[0].reports;
		// the same folder and numbers, other mails
		await collectReports(db, via('after-the-restore').agent);
		expect(mailReports(null, db)[0].reports).toBe(first * 2);
	});

	// regression: the number of a note could be another mail's by then (the mailbox came out of a
	// backup), and the note took the name of that mail, whose report was never read
	it('takes a note of an old panel for the mail that says the same, whatever its number', async () => {
		await collectReports(db, via().agent);
		const [one, , three] = db.select().from(mailReport).orderBy(mailReport.key).all();
		const other = JSON.stringify([{ ip: '192.0.2.1', count: 3, pass: true }]);
		db.delete(mailReport).run();
		db.insert(mailReport)
			.values([
				// one whose mail is gone, under the number mail 1 has now, and one that is right
				{ ...three, key: 'a@x.test f 3' },
				{ ...one, rows: other, key: 'a@x.test f 1' }
			])
			.run();
		const a = via();
		await collectReports(db, a.agent);
		// mails 1 and 3 say the same here: one of them has the note, the other one is new
		expect(mailReports(null, db)[0]).toMatchObject({ reports: 3, passed: 13, failed: 4 });
		const keys = () =>
			db
				.select()
				.from(mailReport)
				.all()
				.map((r) => r.key)
				.sort();
		const all = ['a@x.test 1.here', 'a@x.test 2.here', 'a@x.test 3.here', 'a@x.test f 1'];
		expect(keys()).toEqual(all);
		await collectReports(db, a.agent);
		expect(keys()).toEqual(all);
		expect(a.call.mock.calls.filter(([op]) => op === 'mail.reports.read')).toHaveLength(1);
	});
});
