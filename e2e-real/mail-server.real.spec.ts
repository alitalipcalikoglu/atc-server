// The mail server from one end to the other, on the real engine: set up by the
// panel's own code, then used as a mail program and as a foreign server use it. Mail between two
// mailboxes, the sign-in, no open relay, the sending service with TLS and a password, the signature
// checked with the key the DNS record is made from, spam refused, a new certificate taken up while
// it runs, the reports read, a mailbox removed with its mail, and the whole brought back from a
// backup. The stack has a fixed name and the ports are the server's own, so it runs only on a
// machine that is thrown away and that has none.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import { PANEL_ENV, docker, needs, quietly, type State } from './lib.js';
import { checkDkim, inbox, mail, send, shownCert } from './mail-wire.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const { checkoutAgent, withoutCaddy } = await import('./lib.js');
	await import('../agent/src/ops/all.js');
	return {
		...(await importActual<typeof import('#lib/server/agent/client.js')>()),
		agent: withoutCaddy(await checkoutAgent(), [])
	};
});

import { syncCert } from '../agent/src/ops/mail.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { mailReport } from '#lib/server/db/schema.js';
import { agent } from '#lib/server/agent/client.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { getPlan, listDockerSources, setPlan } from '#lib/server/backup/backup-selection.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { runBackup } from '#lib/server/backup/backups.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';
import { addAccount, addDomain, removeAccount, setRelay } from '#lib/server/mail/edit.js';
import { collectReports } from '#lib/server/mail/reports.js';
import { certWait, installMail, mailState } from '#lib/server/mail/service.js';
import { getMail, listAccounts, listDomains, mailRows } from '#lib/server/mail/store.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';

const HOST = 'mail.real.test';
const [ALI, VELI] = ['ali@real.test', 'veli@real.test'];
const PASSWORD = randomBytes(12).toString('hex');
const RELAY = 'atc-real-test-relay';
/** A foreign server: connections through it come from a container, whose address has a name. */
const OUTSIDE = 'atc-real-test-outside';
const RELAY_IMAGE = 'axllent/mailpit:v1.27.0';
const MINUTE = 60_000;

const ready =
	process.env.ATC_THROWAWAY === '1' &&
	process.getuid?.() === 0 &&
	existsSync('/var/run/docker.sock') &&
	!docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${MAIL_STACK}`);
needs(
	ready,
	'mail-server.real: skipped, it needs root, Docker, no mail server and ATC_THROWAWAY=1'
);

let base = '';
let db: Db;
let repo: BackupRepo;
const repoPassword = randomBytes(12).toString('hex');
const lines: string[] = [];
const run = (job: Job) => follow(job, (l) => lines.push(l));
const login = (user: string) => ({ user, password: PASSWORD });

/** The end of the mail server's own log, for the message of a failure. */
const mailLog = (): string => {
	try {
		const own = "grep -v ' imap' /var/log/mail/mail.log | tail -n 25";
		return docker('exec', `${MAIL_STACK}-mailserver-1`, 'sh', '-c', own);
	} catch {
		return '';
	}
};
/** Tried until it is so: the mail server takes its files up within seconds, not at once. */
async function eventually<T>(look: () => Promise<T>, ok: (v: T) => boolean, ms = 2 * MINUTE) {
	const end = Date.now() + ms;
	for (;;) {
		const got = await look().catch((e: unknown) => e);
		if (!(got instanceof Error) && ok(got as T)) return got as T;
		if (Date.now() > end) {
			const last = got instanceof Error ? got.message : JSON.stringify(got);
			throw new Error(`it did not come to that; the last look: ${last}\n${mailLog()}`);
		}
		await sleep(2000);
	}
}
const healthy = () =>
	eventually(
		async () => mailState(true, await listContainers(true, false)),
		(s) => s === 'running',
		5 * MINUTE
	);
const has = (user: string, subject: string) =>
	eventually(
		() => inbox(user, PASSWORD),
		(all) => all.includes(subject)
	);

/** A mail a server elsewhere brings: it has a name, and mail of a domain without rules. */
const fromOutside = (to: string, text: string) =>
	send({
		port: Number(docker('port', OUTSIDE, '25').split('\n')[0].split(':').at(-1)),
		name: `${OUTSIDE}.${MAIL_STACK}_default`,
		...{ from: '', to, mail: text }
	});

const openssl = (...args: string[]) =>
	execFileSync('openssl', args, { cwd: base, stdio: ['ignore', 'pipe', 'pipe'] });
/** An authority of the test's own, and a pair it signed for a name. */
function pairFor(name: string): { cert: string; key: string } {
	if (!existsSync(`${base}/ca.pem`))
		// prettier-ignore
		openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
			'-days', '30', '-subj', '/CN=Real test authority');
	// prettier-ignore
	openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`,
		'-subj', `/CN=${name}`);
	writeFileSync(`${base}/${name}.ext`, `subjectAltName=DNS:${name}\n`);
	// prettier-ignore
	openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key',
		'-CAcreateserial', '-days', '30', '-extfile', `${name}.ext`, '-out', `${name}.pem`);
	const read = (f: string) => readFileSync(`${base}/${f}`, 'utf8');
	return { cert: read(`${name}.pem`), key: read(`${name}.key`) };
}

describe.skipIf(!ready)('the mail server, on the real engine', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), 'atc-real-test-mail-'));
		db = createDb(`${base}/panel.db`);
		runMigrations(db);
		// where a panel is installed, its key goes with the backup: the restore reads the secrets with it
		const env = existsSync(PANEL_ENV) ? readFileSync(PANEL_ENV, 'utf8') : '';
		const appKey = /^APP_KEY=["']?([^"'\s]+)/m.exec(env)?.[1] ?? randomBytes(32).toString('base64');
		Object.assign(state, { dataDir: base, appKey, db });
		certWait.ms = 0;
		await run(await installMail({ hostname: HOST, first: { address: ALI, password: PASSWORD } }));
		await healthy();
		// prettier-ignore
		docker('run', '-d', '--name', OUTSIDE, '--network', `${MAIL_STACK}_default`, '-p',
			'127.0.0.1::25', 'busybox:1.36', 'nc', '-lk', '-p', '25', '-e', 'nc', 'mailserver', '25');
		await addAccount({ address: VELI, password: PASSWORD, quotaMb: 100 });
		await eventually(
			() => inbox(VELI, PASSWORD),
			() => true
		);
	}, 15 * MINUTE);

	/** Nothing of the mail server is left: neither containers nor its volumes. */
	const removeAll = () => {
		for (const c of [RELAY, OUTSIDE]) quietly(() => docker('rm', '-f', c));
		for (const c of docker('ps', '-aq', '--filter', `name=${MAIL_STACK}`).split('\n'))
			if (c) quietly(() => docker('rm', '-f', c));
		for (const v of docker('volume', 'ls', '-q').split('\n'))
			if (v.startsWith(`${MAIL_STACK}_`)) quietly(() => docker('volume', 'rm', '-f', v));
		quietly(() => docker('network', 'rm', `${MAIL_STACK}_default`));
	};

	afterAll(() => {
		removeAll();
		quietly(() => db?.$client.close());
		if (base) rmSync(base, { recursive: true, force: true });
	});

	it('takes mail of who signed in, on both ports, and shows it to the other mailbox', async () => {
		for (const port of [465, 587] as const) {
			const subject = `inside ${port}`;
			const sent = await send({
				...{ port, login: login(ALI), from: ALI, to: VELI },
				mail: mail(ALI, VELI, subject)
			});
			expect(sent).toMatchObject({ code: 250 });
			await has(VELI, subject);
		}
		await expect(inbox(VELI, 'not the password')).rejects.toThrow(/AUTH/i);
	});

	it('sends nothing for strangers, and nothing in the name of another mailbox', async () => {
		const out = 'someone@outside.test';
		const stranger = await send({ port: 25, from: '', to: out, mail: mail(ALI, out, 'x') });
		expect(stranger.code).toBeGreaterThanOrEqual(450);
		const wrong = { user: ALI, password: 'not the password' };
		const guessed = { port: 465, login: wrong, from: ALI, to: VELI, mail: '' } as const;
		expect((await send(guessed)).code).toBe(535);
		const other = { port: 465, login: login(VELI), from: ALI, to: VELI } as const;
		const spoofed = await send({ ...other, mail: mail(ALI, VELI, 'spoofed') });
		expect(spoofed.code).toBeGreaterThanOrEqual(500);
	});

	it('takes mail from outside and refuses what is spam', async () => {
		// a domain without a rule about its sender (DMARC): real ones have strict ones
		const from = 'someone@outside.test';
		const outside = (subject: string, text?: string) =>
			fromOutside(ALI, mail(from, ALI, subject, text));
		expect((await outside('from outside')).text).toMatch(/^250/);
		// the text every spam filter knows for a test
		const spam = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';
		expect((await outside('spam', spam)).code).toBeGreaterThanOrEqual(500);
	});

	it('sends out through the sending service, signed with the key of its domain', async () => {
		const { cert, key } = pairFor('relay.real.test');
		mkdirSync(`${base}/relay`);
		writeFileSync(`${base}/relay/cert.pem`, cert);
		writeFileSync(`${base}/relay/key.pem`, key);
		writeFileSync(`${base}/relay/users`, 'api:relay-word');
		// prettier-ignore
		docker('run', '-d', '--name', RELAY, '--network', `${MAIL_STACK}_default`,
			'--network-alias', 'relay.real.test', '-p', '127.0.0.1::8025', '-v', `${base}/relay:/r:ro`,
			'-e', 'MP_SMTP_AUTH_FILE=/r/users', '-e', 'MP_SMTP_TLS_CERT=/r/cert.pem',
			'-e', 'MP_SMTP_TLS_KEY=/r/key.pem', '-e', 'MP_SMTP_REQUIRE_STARTTLS=true', RELAY_IMAGE);
		const [box] = docker('ps', '-q', '--filter', `name=${MAIL_STACK}`).split('\n');
		docker('cp', `${base}/ca.pem`, `${box}:/usr/local/share/ca-certificates/real-test.crt`);
		docker('exec', box, 'update-ca-certificates');
		const passwordEnc = encryptSecret('relay-word');
		await setRelay({ host: 'relay.real.test', port: 1025, user: 'api', passwordEnc });
		const api = `http://${docker('port', RELAY, '8025').split('\n')[0]}/api/v1`;
		const out = 'someone@outside.test';
		const arrived = async () => {
			const all = (await (await fetch(`${api}/messages`)).json()) as { messages: { ID: string }[] };
			return all.messages;
		};
		// the relay map is taken up some seconds after it was written
		await sleep(15_000);
		const sent = await send({
			...{ port: 465, login: login(ALI), from: ALI, to: out },
			mail: mail(ALI, out, 'to the world', 'Merhaba.\r\n\r\n.a dot first')
		});
		expect(sent).toMatchObject({ code: 250 });
		const [m] = await eventually(arrived, (l) => l.length > 0);
		const raw = await (await fetch(`${api}/message/${m.ID}/raw`)).text();
		const { dkimKey } = (await mailRows()).domains[0];
		expect(checkDkim(raw, dkimKey)).toEqual({
			...{ domain: 'real.test', selector: 'atc', bodyHolds: true, holds: true }
		});
		expect(raw).toContain('Return-Path: <ali@real.test>');
	});

	it('shows a new certificate without being started again', async () => {
		const before = {
			cert: await shownCert(),
			id: docker('ps', '-q', '--filter', `name=${MAIL_STACK}-mail`)
		};
		const { cert, key } = pairFor(HOST);
		const [store, loaded] = [join(base, 'store'), join(base, 'loaded')];
		mkdirSync(loaded);
		writeFileSync(join(loaded, 'a.crt'), cert);
		writeFileSync(join(loaded, 'a.key'), key);
		const synced = await syncCert(
			`${STACKS_DIR()}/${MAIL_STACK}`,
			HOST,
			{ store, loaded },
			{ uid: 0, gid: 0 },
			// the authority of this test stands for one everybody knows
			[readFileSync(join(base, 'ca.pem'), 'utf8')]
		);
		expect(synced).toMatchObject({ source: 'authority', changed: true });
		await eventually(shownCert, (now) => now !== before.cert, 3 * MINUTE);
		expect(docker('ps', '-q', '--filter', `name=${MAIL_STACK}-mail`)).toBe(before.id);
		await has(VELI, 'inside 465');
	});

	it('reads a report about its mail once', async () => {
		const day = Math.floor(Date.now() / 1000);
		const xml = `<?xml version="1.0"?><feedback><report_metadata><org_name>real.example</org_name>
<date_range><begin>${day - 86_400}</begin><end>${day}</end></date_range></report_metadata>
<policy_published><domain>real.test</domain><p>none</p></policy_published><record><row>
<source_ip>203.0.113.7</source_ip><count>3</count><policy_evaluated><disposition>none</disposition>
<dkim>pass</dkim><spf>pass</spf></policy_evaluated></row></record></feedback>`;
		const to = 'mailreports@real.test';
		const report = mail('r@outside.test', to, 'Report domain: real.test')
			.replace(
				/Content-Type: .*/,
				'Content-Type: application/gzip\r\nContent-Transfer-Encoding: base64'
			)
			.replace(
				'Hello.',
				gzipSync(xml)
					.toString('base64')
					.replace(/(.{76})/g, '$1\r\n')
			);
		expect((await fromOutside(to, report)).text).toMatch(/^250/);
		// the filter may lay it among the unwanted mail: it is read from every folder
		const collected = async () => {
			await collectReports();
			return db.select().from(mailReport).all();
		};
		await eventually(collected, (l) => l.some((r) => r.org === 'real.example'));
		const rows = await collected();
		expect(rows.filter((r) => r.org === 'real.example')).toHaveLength(1);
		expect(new Set(rows.map((r) => r.key.split(' ')[1])).size).toBe(rows.length);
	});

	it('removes a mailbox with its mail: the next one of that name is empty', async () => {
		const third = { address: 'gecici@real.test', password: PASSWORD, quotaMb: null };
		await addAccount(third);
		const { address } = third;
		// the two halves of the mail server take a new mailbox up a second apart
		await eventually(
			() => inbox(address, PASSWORD),
			() => true
		);
		const inside = { port: 465, login: login(ALI), from: ALI, to: address } as const;
		const sent = await send({ ...inside, mail: mail(ALI, address, 'old mail') });
		expect(sent).toMatchObject({ code: 250 });
		await has(address, 'old mail');
		expect(await removeAccount(address)).toEqual({});
		await eventually(
			() =>
				inbox(address, PASSWORD).then(
					() => false,
					() => true
				),
			(refused) => refused
		);
		await addAccount(third);
		const now = await eventually(
			() => inbox(address, PASSWORD),
			() => true
		);
		expect(now).toEqual([]);
	});

	it('comes back from a backup as it was: mail, mailboxes, nothing made since', async () => {
		if (!(await agent.call('restic.status', {})).installed)
			await agent.call('restic.install', {}, { timeoutMs: 10 * MINUTE });
		({ repo } = await connectRepo(
			{ kind: 'local', path: `${base}/repo`, password: repoPassword },
			'atc-real-test-mail'
		));
		setPlan({
			...getPlan(),
			...{ enabled: false, includeData: true, includeApps: false, includeSites: false },
			...{ includeDatabases: false, includeDocker: true }
		});
		await run(
			runBackup('manual', {
				db,
				repoIds: [repo.id],
				docker: async (d) => (await listDockerSources(d)).filter((s) => s.name === MAIL_STACK)
			})
		);
		const files = lastRun('files', db, repo.id)!;
		// a machine of the tests has no panel installed: its own folders are not there to be copied
		const told = lines
			.filter((l) => /warning|failed|not consistent/.test(l))
			.filter((l) => !/\/etc\/(atc-server|caddy) does not exist/.test(l));
		expect(told).toEqual([]);
		expect(files.snapshotId).toBeTruthy();
		const { hostname } = getMail()!;

		await addDomain('sonra.test');
		await addAccount({ address: 'yeni@sonra.test', password: PASSWORD, quotaMb: null });
		await removeAccount(VELI);
		expect(listAccounts().map((a) => a.address)).not.toContain(VELI);

		await run(restoreFiles(repo, files.snapshotId!, [], { db }));
		const [opened] = listRestores(db);
		const what = { kind: 'docker', id: sourceTag({ kind: 'stack', name: MAIL_STACK }) } as const;
		await run(restoreItem(opened, what, 'test', { db }));
		await healthy();
		expect(getMail()).toMatchObject({ hostname, enabled: true });
		expect(listAccounts().map((a) => a.address)).toEqual([
			ALI,
			'veli@real.test',
			'gecici@real.test'
		]);
		await has(VELI, 'inside 465');
		await expect(inbox('yeni@sonra.test', PASSWORD)).rejects.toThrow();
		// it works on: a new mail after the restore
		const again = { port: 465, login: login(ALI), from: ALI, to: VELI } as const;
		const sent = await send({ ...again, mail: mail(ALI, VELI, 'after the restore') });
		expect(sent).toMatchObject({ code: 250 });
		await has(VELI, 'after the restore');
	});

	// the secrets in the backup are made with the key of the server it was taken on, which goes with
	// it only where a panel is installed
	it.skipIf(!existsSync(PANEL_ENV))(
		'comes to another server, whose panel has a key of its own',
		async () => {
			const { snapshotId } = lastRun('files', db, repo.id)!;
			const [before] = (await mailRows()).domains;
			const oldKey = listDomains(db)[0].dkimKeyEnc;

			removeAll();
			rmSync(`${STACKS_DIR()}/${MAIL_STACK}`, { recursive: true, force: true });
			const other = createDb(`${base}/other.db`);
			runMigrations(other);
			quietly(() => db.$client.close());
			db = other;
			Object.assign(state, { appKey: randomBytes(32).toString('base64'), db });
			expect(getMail()).toBeUndefined();

			const there = await connectRepo(
				{ kind: 'local', path: `${base}/repo`, password: repoPassword },
				'atc-real-test-mail'
			);
			expect(there.existed).toBe(true);
			await run(restoreFiles(there.repo, snapshotId!, [], { db }));
			const [opened] = listRestores(db);
			const what = { kind: 'docker', id: sourceTag({ kind: 'stack', name: MAIL_STACK }) } as const;
			await run(restoreItem(opened, what, 'test', { db }));
			// the restore itself waited for the mail server
			expect(mailState(true, await listContainers(true, false))).toBe('running');
			expect(listAccounts().map((a) => a.address)).toContain(VELI);
			await has(VELI, 'inside 465');
			// the same signature, kept with this server's key; the word of the sending service too
			expect((await mailRows()).domains[0]).toEqual(before);
			expect(listDomains(db)[0].dkimKeyEnc).not.toBe(oldKey);
			expect(decryptSecret(getMail()!.relay!.passwordEnc)).toBe('relay-word');
			const again = { port: 465, login: login(ALI), from: ALI, to: VELI } as const;
			const sent = await send({ ...again, mail: mail(ALI, VELI, 'on the other server') });
			expect(sent).toMatchObject({ code: 250 });
			await has(VELI, 'on the other server');
		}
	);
});
