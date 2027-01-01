import { AsyncResource } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { type Db } from '#lib/server/db/index.js';
import { mailAccount, mailDomain, stack } from '#lib/server/db/schema.js';
import { setSetting } from '#lib/server/settings.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { resetJobs, settled } from '#lib/server/platform/jobs.js';
import { composeDangers } from '#lib/shared/compose-risk.js';
import { isMailAddress, mailDomainOf } from '#lib/mail.js';

const state = vi.hoisted(() => ({ db: null as Db | null, applied: [] as (string | undefined)[] }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<object>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/sites/container-sites.js', async (orig) => ({
	...(await orig<object>()),
	followContainers: () => Promise.resolve()
}));
vi.mock('#lib/server/platform/room.js', async (orig) => ({
	...(await orig<object>()),
	needRoom: () => Promise.resolve()
}));
vi.mock('#lib/server/caddy/load.js', async (orig) => ({
	...(await orig<object>()),
	applyCaddy: () => {
		const s = getMail(state.db!);
		state.applied.push(s?.enabled ? s.hostname : undefined);
		return Promise.resolve([]);
	}
}));

import { encryptSecret } from '#lib/server/crypto.js';
import { stackWatch } from '#lib/server/docker/stack-watch.js';
import { buildCaddyConfig } from '#lib/server/caddy/load.js';
import { domainConflicts, servedNames } from '#lib/server/sites/names.js';
import { mailCompose, mailFiles, roleAliases } from './files.js';
import {
	certWait,
	installMail,
	mailState,
	removeMail,
	runStamp,
	switchMail,
	syncMailCert,
	mailRuns
} from './service.js';
import {
	addAccount,
	addDomain,
	filesRefresh,
	finishRemovals,
	refreshMail,
	removeAccount,
	removeAlias,
	removeDomain,
	saveAlias,
	setAccountPassword,
	setAccountQuota,
	setRelay
} from './edit.js';
import {
	boxesLeft,
	changeMail,
	changeMailRows,
	countAccounts,
	getMail,
	listAccounts,
	listAliases,
	listDomains,
	mailRows
} from './store.js';
import { besideMail, holdMail } from './turn.js';
import { testDb } from '#lib/server/db/db-testing.js';

const PASSWORD = 'a long enough one';
const input = {
	hostname: 'mail.example.test',
	first: { address: 'a@example.test', password: PASSWORD }
};

/** Answers like an agent; `fail`: the operations it refuses. */
function agentOf(
	opts: {
		cert?: 'authority' | 'self';
		fail?: (op: string, p: never) => boolean;
		answer?: Record<string, (p: never) => unknown>;
	} = {}
) {
	const calls: { op: string; p: Record<string, unknown> }[] = [];
	const call = (op: string, p: Record<string, unknown>) => {
		calls.push({ op, p });
		if (opts.fail?.(op, p as never)) return Promise.reject(new Error(`${op} refused`));
		if (opts.answer?.[op]) return Promise.resolve(opts.answer[op](p as never));
		if (op === 'mail.cert.sync')
			return Promise.resolve({
				source: opts.cert ?? 'authority',
				notAfter: '2027-03-01T00:00:00.000Z',
				changed: true
			});
		if (op === 'docker.containers') return Promise.resolve({ containers: [] });
		if (op === 'fs.list') return Promise.resolve({ entries: [] });
		return Promise.resolve({ ok: true });
	};
	return {
		via: { call } as unknown as AgentLike,
		calls,
		verbs: () =>
			calls
				.filter((c) => c.op === 'docker.compose')
				.map((c) => c.p.verb)
				// what changes the containers, not the questions beside it
				.filter((v) => v !== 'config' && v !== 'ps'),
		file: (name: string) =>
			calls.filter((c) => c.op === 'fs.write' && String(c.p.path).endsWith(`/${name}`)).at(-1)?.p
				.content as string
	};
}

beforeEach(() => {
	state.db = testDb();
	state.applied = [];
	Object.assign(filesRefresh, { done: false, job: null, fails: 0, notBefore: 0 });
	Object.assign(certWait, { ms: 20, everyMs: 5 });
	Object.assign(stackWatch, { ms: 1, healthMs: 1, everyMs: 1 });
});
afterEach(() => resetJobs());

describe('mail addresses', () => {
	it('takes what the files of the mail server can hold and nothing that breaks a line of them', () => {
		for (const ok of ['a@b.com', 'ad.soyad-1_x@mail.example.com.tr'])
			expect(isMailAddress(ok)).toBe(true);
		for (const bad of [
			'',
			'@b.com',
			'a@b',
			'a b@c.com',
			'a|b@c.com',
			'a\n@c.com',
			'.a@c.com',
			'a..b@c.com',
			'A@c.com',
			'a:b@c.com',
			`${'a'.repeat(65)}@c.com`
		])
			expect(isMailAddress(bad), bad).toBe(false);
		expect(mailDomainOf('a@b.com')).toBe('b.com');
	});
});

describe('the files of the mail server', () => {
	const yaml = mailCompose({
		hostname: 'mail.example.test',
		domain: 'example.test',
		timezone: 'Europe/Istanbul'
	});
	const service = (
		parse(yaml) as {
			services: { mailserver: { ports: string[]; environment: Record<string, string> } };
		}
	).services.mailserver;

	it('opens the four ports on every address, trusts no network and lets nobody forge a sender', () => {
		expect(service.ports).toEqual([25, 465, 587, 993].map((p) => `0.0.0.0:${p}:${p}`));
		expect(service.environment).toMatchObject({
			DMS_TRUSTED_NETWORKS: 'none',
			SPOOF_PROTECTION: '1',
			SSL_TYPE: 'manual',
			ENABLE_CLAMAV: '0',
			ENABLE_FAIL2BAN: '1'
		});
	});
	it('asks for nothing the agent refuses', () => {
		expect(composeDangers(parse(yaml), '/srv/stacks/atc-mail')).toEqual([]);
	});
	const account = (address: string, quotaMb: number | null = null) => ({
		address,
		passwordHash: '$argon2id$v=19$h',
		quotaMb
	});
	it('writes accounts, aliases, quotas and keys, and an empty file instead of none', () => {
		const files = mailFiles({
			domains: [{ domain: 'x.test', dkimKey: 'PEM' }],
			accounts: [account('a@x.test', 500), account('b@x.test')],
			aliases: [{ source: 'info@x.test', target: 'a@x.test,out@else.test' }],
			relay: { host: 'smtp.relay.test', port: 587, user: 'api', password: 'a b#c' }
		});
		const at = '[smtp.relay.test]:587';
		// notices of the server have no sender (`<>`): they go the same way
		expect(files['postfix-relaymap.cf'].content).toBe(`@x.test ${at}\n<> ${at}\n`);
		expect(files['postfix-sasl-password.cf']).toEqual({
			content: `${at} api:a b#c\n`,
			mode: 0o600
		});
		// the password goes to nobody whose certificate is not checked
		expect(files['atc-relay-tls.cf'].content).toBe(`${at} secure\n`);
		// found on a live server: SRS gave the mail of our own domains another sender
		expect(files['atc-own-senders.regexp'].content).toBe('/^(.+@x\\.test)$/ $1\n');
		expect(files['user-patches.sh'].content).toContain('atc-own-senders.regexp, tcp:');
		expect(files['postfix-accounts.cf']).toEqual({
			content: 'a@x.test|{ARGON2ID}$argon2id$v=19$h\nb@x.test|{ARGON2ID}$argon2id$v=19$h\n',
			mode: 0o600
		});
		expect(files['postfix-virtual.cf'].content).toBe(
			'info@x.test a@x.test,out@else.test\npostmaster@x.test a@x.test\nabuse@x.test a@x.test\nmailreports@x.test a@x.test\n'
		);
		expect(files['dovecot-quotas.cf'].content).toBe('a@x.test:500M\n');
		expect(files['rspamd/dkim/x.test-atc.private'].content).toBe('PEM');
		// the key of the exact domain: mail of posta.example.com is not signed as example.com
		expect(files['rspamd/override.d/dkim_signing.conf'].content).toContain('use_esld = false;');
		expect(
			mailFiles({ domains: [], accounts: [], aliases: [], relay: null })['postfix-virtual.cf']
				.content
		).toBe('');
	});
	it('leaves postmaster and abuse to the owner once they are an address of theirs', () => {
		const r = roleAliases({
			domains: [{ domain: 'x.test' }, { domain: 'y.test' }],
			accounts: [account('a@x.test'), account('postmaster@x.test')],
			aliases: [{ source: 'abuse@x.test', target: 'a@x.test' }]
		});
		// a domain without a mailbox of its own: the first one of the server
		expect(r).toEqual([
			{ source: 'mailreports@x.test', target: 'a@x.test' },
			{ source: 'postmaster@y.test', target: 'a@x.test' },
			{ source: 'abuse@y.test', target: 'a@x.test' },
			{ source: 'mailreports@y.test', target: 'a@x.test' }
		]);
	});
});

describe('setting up, switching and removing', () => {
	const done = async (job: { id: string; status: string; error?: string | null }) => {
		await settled(job.id, 5000);
		return job.status;
	};

	it('writes the files and the certificate before the container starts', async () => {
		const a = agentOf();
		expect(await done(await installMail(input, state.db!, a.via))).toBe('ok');
		expect(a.verbs()).toEqual(['pull', 'build', 'up']);
		const ops = a.calls.map((c) => c.op);
		const up = a.calls.findIndex((c) => c.p.verb === 'up');
		expect(ops.indexOf('mail.cert.sync')).toBeGreaterThan(-1);
		expect(ops.indexOf('mail.cert.sync')).toBeLessThan(up);
		expect(ops.lastIndexOf('fs.write')).toBeLessThan(up);
		expect(a.file('postfix-accounts.cf')).toMatch(/^a@example\.test\|\{ARGON2ID\}\$argon2id\$/);
		expect(getMail(state.db!)).toMatchObject({ enabled: true, cert: { source: 'authority' } });
		expect(state.applied).toEqual(['mail.example.test']);
		// the password itself is in nothing that was sent or kept
		expect(JSON.stringify([a.calls, await mailRows(state.db!)])).not.toContain(PASSWORD);
	});

	it('starts with a certificate of its own when no real one comes', async () => {
		const a = agentOf({ cert: 'self' });
		const job = await installMail(input, state.db!, a.via);
		expect(await done(job)).toBe('ok');
		expect(a.verbs()).toContain('up');
		expect(getMail(state.db!)?.cert?.source).toBe('self');
	});

	it('leaves nothing behind when the stack is refused', async () => {
		const a = agentOf({ fail: (_op, p: { verb?: string }) => p.verb === 'config' });
		await expect(installMail(input, state.db!, a.via)).rejects.toThrow();
		expect(getMail(state.db!)).toBeUndefined();
		expect(countAccounts(state.db!)).toBe(0);
		expect(state.db!.select().from(stack).all()).toEqual([]);
	});

	it('sets up one server for two set-ups at once; the refused one takes nothing back', async () => {
		const a = agentOf();
		const other = {
			hostname: 'mx.other.test',
			first: { address: 'z@other.test', password: PASSWORD }
		};
		const [one, two] = await Promise.allSettled([
			installMail(input, state.db!, a.via),
			installMail(other, state.db!, a.via)
		]);
		expect(two.status).toBe('rejected');
		expect(one.status === 'fulfilled' && (await done(one.value))).toBe('ok');
		expect(getMail(state.db!)?.hostname).toBe('mail.example.test');
		expect(listAccounts(state.db!).map((x) => x.address)).toEqual(['a@example.test']);
	});

	it('keeps the domains of an earlier server, with their keys, when a new one is refused', async () => {
		const a = agentOf({ fail: (_op, p: { verb?: string }) => p.verb === 'config' });
		const kept = { domain: 'old.test', dkimKeyEnc: 'v1:kept', createdAt: '2026-01-01' };
		state.db!.insert(mailDomain).values(kept).run();
		await expect(installMail(input, state.db!, a.via)).rejects.toThrow();
		expect(listDomains(state.db!)).toMatchObject([kept]);
	});

	it('takes the container away when switched off, and brings it back', async () => {
		const a = agentOf();
		await done(await installMail(input, state.db!, a.via));
		expect(await done(switchMail(false, state.db!, a.via))).toBe('ok');
		expect(a.verbs().at(-1)).toBe('down');
		expect(a.calls.some((c) => c.op === 'docker.compose' && c.p.removeVolumes === true)).toBe(
			false
		);
		expect(getMail(state.db!)?.enabled).toBe(false);
		expect(state.applied.at(-1)).toBeUndefined();
		// off: the hourly task asks the agent for nothing
		const before = a.calls.length;
		await syncMailCert(state.db!, a.via);
		expect(a.calls.length).toBe(before);
		expect(await done(switchMail(true, state.db!, a.via))).toBe('ok');
		expect(a.verbs().at(-1)).toBe('up');
	});

	// regression: the hourly certificate wrote into the folder that was being removed
	it('is removed alone: no certificate, no edit, and only after a deletion under way', async () => {
		let down = () => undefined as void;
		const slow = new Promise<void>((r) => (down = r));
		let removing = false;
		const a = agentOf({
			answer: {
				'docker.compose': (p: { verb: string }) =>
					p.verb === 'down' ? ((removing = true), slow.then(() => ({ ok: true }))) : { ok: true }
			}
		});
		await done(await installMail(input, state.db!, a.via));
		let boxGone = () => undefined as void;
		const box = besideMail(() => new Promise<void>((r) => (boxGone = r)));
		const job = removeMail({ data: true, dns: null }, state.db!, a.via);
		await new Promise((r) => setTimeout(r, 20));
		expect(removing).toBe(false);
		boxGone();
		await box;
		await vi.waitFor(() => expect(removing).toBe(true));
		const before = a.calls.length;
		await syncMailCert(state.db!, a.via);
		await expect(addDomain('new.test', state.db!, a.via)).rejects.toThrow(
			/kaldırılıyor|being removed/
		);
		expect(a.calls.length).toBe(before);
		down();
		expect(await done(job)).toBe('ok');
		expect(getMail(state.db!)).toBeUndefined();
		// free again
		expect(await done(await installMail(input, state.db!, a.via))).toBe('ok');
	});

	// regression: a restore that began while the certificate was brought got the setting of before
	it('brings the certificate before a restore begins, and not while one is at work', async () => {
		let bring = () => undefined as void;
		const slow = new Promise<void>((r) => (bring = r));
		const cert = { source: 'authority', notAfter: '2027-06-01T00:00:00.000Z' };
		const a = agentOf({ answer: { 'mail.cert.sync': () => slow.then(() => cert) } });
		const synced = () => a.calls.filter((c) => c.op === 'mail.cert.sync').length;
		setSetting('mail', { hostname: 'old.test', enabled: true, cert: null }, state.db!);
		const sync = syncMailCert(state.db!, a.via);
		const seen: unknown[] = [];
		let meanwhile = Promise.resolve();
		const outside = new AsyncResource('outside');
		const restore = holdMail(async () => {
			seen.push(getMail(state.db!)?.cert);
			changeMail({ hostname: 'restored.test', cert: null }, state.db!);
			meanwhile = outside.runInAsyncScope(() => syncMailCert(state.db!, a.via));
			await meanwhile;
		});
		await new Promise((r) => setTimeout(r, 5));
		expect(seen).toEqual([]);
		bring();
		await Promise.all([sync, restore]);
		expect(seen).toEqual([cert]);
		expect(synced()).toBe(1);
		expect(getMail(state.db!)).toMatchObject({ hostname: 'restored.test', cert: null });
	});

	it('runs only when it is up and its health check has passed', () => {
		const c = (state: string, status: string) => [{ composeProject: 'atc-mail', state, status }];
		expect(mailRuns(c('running', 'Up 2 minutes (healthy)'))).toBe(true);
		for (const [s, status] of [
			['exited', 'Exited (0) 1 second ago'],
			['running', 'Up 3 seconds (health: starting)'],
			['running', 'Up 2 minutes (unhealthy)']
		])
			expect(mailRuns(c(s, status)), status).toBe(false);
		expect(mailRuns([])).toBe(false);
	});

	it('stays switched on in the panel when the container could not be taken away', async () => {
		const a = agentOf({ fail: (_op, p: { verb?: string }) => p.verb === 'down' });
		await done(await installMail(input, state.db!, a.via));
		expect(await done(switchMail(false, state.db!, a.via))).toBe('failed');
		expect(getMail(state.db!)?.enabled).toBe(true);
	});

	it('keeps the mailboxes at a removal unless they are to go, and starts again with them', async () => {
		const a = agentOf();
		await done(await installMail(input, state.db!, a.via));
		expect(await done(removeMail({ data: false, dns: null }, state.db!, a.via))).toBe('ok');
		expect(getMail(state.db!)).toBeUndefined();
		expect(countAccounts(state.db!)).toBe(1);
		const again = await installMail({ hostname: 'mx.example.test', first: null }, state.db!, a.via);
		expect(await done(again)).toBe('ok');
		expect(a.file('postfix-accounts.cf')).toContain('a@example.test|');
		expect(await done(removeMail({ data: true, dns: null }, state.db!, a.via))).toBe('ok');
		expect(a.calls.filter((c) => c.p.verb === 'down').at(-1)?.p.removeVolumes).toBe(true);
		expect(countAccounts(state.db!)).toBe(0);
	});
});

describe('the way out', () => {
	const relay = { host: 'smtp.relay.test', port: 587, user: 'api' };
	it('is written with its password, which is kept encrypted, and put back when that fails', async () => {
		const ok = agentOf();
		const job = await installMail(input, state.db!, ok.via);
		await settled(job.id, 5000);
		const passwordEnc = encryptSecret('hidden-one');
		await setRelay({ ...relay, passwordEnc }, state.db!, ok.via);
		expect(ok.file('postfix-sasl-password.cf')).toContain('api:hidden-one');
		expect(JSON.stringify(getMail(state.db!))).not.toContain('hidden-one');
		const bad = agentOf({ fail: (op) => op === 'fs.write' });
		await expect(setRelay(null, state.db!, bad.via)).rejects.toThrow();
		expect(getMail(state.db!)?.relay).toMatchObject(relay);
		await setRelay(null, state.db!, ok.via);
		expect(ok.file('postfix-relaymap.cf')).toBe('');
	});
	it('restarts a server that an earlier version of the panel started, once', async () => {
		const a = agentOf();
		await settled((await installMail(input, state.db!, a.via)).id, 5000);
		changeMail({ started: 'an earlier one' }, state.db!);
		const { jobId } = await refreshMail(state.db!, a.via);
		await settled(jobId!, 5000);
		expect(a.verbs().filter((v) => v === 'up')).toHaveLength(2);
		expect(getMail(state.db!)?.started).toBe(runStamp(state.db!));
		expect(await refreshMail(state.db!, a.via)).toEqual({});
	});
});

describe('the files after a start of the panel', () => {
	it('are tried again when the job failed, ever more seldom, until it ends well', async () => {
		let refuse = false;
		const a = agentOf({ fail: (_op, p: { verb?: string }) => refuse && p.verb === 'up' });
		await settled((await installMail(input, state.db!, a.via)).id, 5000);
		changeMail({ started: 'an earlier one' }, state.db!);
		refuse = true;
		const hour = 3_600_000;
		const at = async (h: number) => {
			const { jobId } = await refreshMail(state.db!, a.via, h * hour);
			if (jobId) await settled(jobId, 5000);
			return jobId !== undefined;
		};
		const tried: number[] = [];
		for (let h = 1; h <= 20; h++) if (await at(h)) tried.push(h);
		expect(tried).toEqual([1, 2, 6, 19]);
		refuse = false;
		expect(await at(43)).toBe(false);
		expect(await at(44)).toBe(true);
		expect(getMail(state.db!)?.started).toBe(runStamp(state.db!));
		expect([await at(45), await at(46)]).toEqual([false, false]);
		expect(filesRefresh.done).toBe(true);
	});
});

describe('the name of the mail server', () => {
	it('gets a certificate from Caddy while it is on, and no site can take it', async () => {
		const a = agentOf();
		const job = await installMail(input, state.db!, a.via);
		await settled(job.id, 5000);
		const panel = { domain: null, port: 3900, tls: false };
		const config = () => JSON.stringify(buildCaddyConfig(state.db!, panel));
		expect(config()).toContain('"@id":"mail","match":[{"host":["mail.example.test"]}]');
		expect(config()).toContain('":443"');
		expect(servedNames(state.db!, panel)).toContain('mail.example.test');
		const off = switchMail(false, state.db!, a.via);
		await settled(off.id, 5000);
		expect(config()).not.toContain('mail.example.test');
		// switched off it still is the mail server's
		expect(
			domainConflicts(['mail.example.test', 'x.test'], [], undefined, panel, state.db!)
		).toEqual(['mail.example.test']);
	});
});

describe('the state that is shown', () => {
	const c = (status: string, state = 'running') => [{ composeProject: 'atc-mail', state, status }];
	it('tells off, stopped and unknown apart', () => {
		expect(mailState(false, null)).toBe('off');
		expect(mailState(true, null)).toBe('unknown');
		expect(mailState(true, [])).toBe('stopped');
		expect(mailState(true, c('Exited (1)', 'exited'))).toBe('stopped');
		expect(mailState(true, c('Up 3 seconds (health: starting)'))).toBe('starting');
		expect(mailState(true, c('Up 2 hours (unhealthy)'))).toBe('unhealthy');
		expect(mailState(true, c('Up 2 hours (healthy)'))).toBe('running');
	});
});

describe('domains, mailboxes and aliases', () => {
	const BOX = '/var/lib/docker/volumes/atc-mail_mail-data/_data';
	const volumes = {
		'docker.volumes': () => ({ volumes: [{ name: 'atc-mail_mail-data', mountpoint: BOX }] })
	};
	const same = { 'fs.realpath': (p: { paths: string[] }) => ({ paths: p.paths }) };
	const setUp = async (a: ReturnType<typeof agentOf>) => {
		const job = await installMail(input, state.db!, a.via);
		await settled(job.id, 5000);
	};
	const deleted = (a: ReturnType<typeof agentOf>) =>
		a.calls.filter((c) => c.op === 'fs.delete').flatMap((c) => c.p.paths);

	it('writes each change to the files without starting the mail server again', async () => {
		const a = agentOf();
		await setUp(a);
		const ups = a.verbs().length;
		await addDomain('posta.test', state.db!, a.via);
		expect(a.file('posta.test-atc.private')).toContain('BEGIN PRIVATE KEY');
		await addAccount(
			{ address: 'b@posta.test', password: PASSWORD, quotaMb: 2048 },
			state.db!,
			a.via
		);
		expect(a.file('postfix-accounts.cf')).toContain('b@posta.test|{ARGON2ID}');
		expect(a.file('dovecot-quotas.cf')).toBe('b@posta.test:2048M\n');
		await setAccountQuota('b@posta.test', null, state.db!, a.via);
		expect(a.file('dovecot-quotas.cf')).toBe('');
		const before = a.file('postfix-accounts.cf');
		await setAccountPassword('b@posta.test', 'another long one', state.db!, a.via);
		expect(a.file('postfix-accounts.cf')).not.toBe(before);
		await saveAlias('info@posta.test', ['b@posta.test'], state.db!, a.via);
		await saveAlias('info@posta.test', ['b@posta.test', 'x@else.test'], state.db!, a.via);
		expect(a.file('postfix-virtual.cf')).toContain('info@posta.test b@posta.test,x@else.test\n');
		await removeAlias('info@posta.test', state.db!, a.via);
		expect(a.file('postfix-virtual.cf')).not.toContain('info@');
		expect(a.verbs().length).toBe(ups);
	});

	it('signs with the same key for the life of a domain, kept encrypted', async () => {
		const a = agentOf();
		await setUp(a);
		const key = a.file('example.test-atc.private');
		await addDomain('posta.test', state.db!, a.via);
		expect(a.file('example.test-atc.private')).toBe(key);
		expect(listDomains(state.db!)[0].dkimKeyEnc).toMatch(/^v1:/);
	});

	it('takes a change back when the files cannot be written', async () => {
		let refuse = false;
		const a = agentOf({ fail: (op) => refuse && op === 'fs.write' });
		await setUp(a);
		await saveAlias('info@example.test', ['a@example.test'], state.db!, a.via);
		refuse = true;
		await expect(addDomain('posta.test', state.db!, a.via)).rejects.toThrow('refused');
		await expect(removeAlias('info@example.test', state.db!, a.via)).rejects.toThrow('refused');
		expect(listDomains(state.db!).map((d) => d.domain)).toEqual(['example.test']);
		expect(listAliases(state.db!)).toHaveLength(1);
		expect(listAccounts(state.db!)).toHaveLength(1);
	});

	it('deletes the mail of a removed mailbox and nothing else', async () => {
		const a = agentOf({ answer: { ...volumes, ...same } });
		await setUp(a);
		await addAccount(
			{ address: 'b.c@example.test', password: PASSWORD, quotaMb: null },
			state.db!,
			a.via
		);
		expect(await removeAccount('b.c@example.test', state.db!, a.via)).toEqual({});
		expect(deleted(a)).toEqual([`${BOX}/example.test/b.c`]);
		// regression: a link made between the question and the deletion led root elsewhere
		expect(a.calls.find((c) => c.op === 'fs.delete')!.p.below).toBe(BOX);
		expect(a.file('postfix-accounts.cf')).not.toContain('b.c@');
	});

	it('does not follow a link out of the mailboxes, and says that mail was left', async () => {
		const a = agentOf({ answer: { ...volumes, 'fs.realpath': () => ({ paths: ['/etc/b'] }) } });
		await setUp(a);
		await addAccount(
			{ address: 'b@example.test', password: PASSWORD, quotaMb: null },
			state.db!,
			a.via
		);
		expect((await removeAccount('b@example.test', state.db!, a.via)).warning).toContain(
			'b@example.test'
		);
		expect(deleted(a)).toEqual([]);
		expect(listAccounts(state.db!)).toHaveLength(1);
	});

	it('gives an address out again only when its old mail is gone, over a restart too', async () => {
		let refuse = true;
		const a = agentOf({
			answer: { ...volumes, ...same },
			fail: (op) => refuse && op === 'fs.delete'
		});
		await setUp(a);
		const b = { address: 'b@example.test', password: PASSWORD, quotaMb: null };
		await addAccount(b, state.db!, a.via);
		expect((await removeAccount(b.address, state.db!, a.via)).warning).toBeDefined();
		expect(boxesLeft(state.db!)).toEqual([b.address]);
		await expect(addAccount(b, state.db!, a.via)).rejects.toThrow(b.address);
		await finishRemovals(state.db!, a.via);
		expect(boxesLeft(state.db!)).toEqual([b.address]);
		refuse = false;
		await finishRemovals(state.db!, a.via);
		expect(boxesLeft(state.db!)).toEqual([]);
		await addAccount(b, state.db!, a.via);
		expect(listAccounts(state.db!)).toHaveLength(2);
	});

	it('does not delete the mail of a mailbox a restore brought back meanwhile', async () => {
		const a = agentOf({ answer: { ...volumes, ...same } });
		await setUp(a);
		setSetting('mail_boxes_left', ['a@example.test'], state.db!);
		await finishRemovals(state.db!, a.via);
		expect(deleted(a)).toEqual([]);
		expect(boxesLeft(state.db!)).toEqual([]);
	});

	it('keeps the last mailbox when two are removed at once', async () => {
		const a = agentOf({ answer: { ...volumes, ...same } });
		await setUp(a);
		await addAccount(
			{ address: 'b@example.test', password: PASSWORD, quotaMb: null },
			state.db!,
			a.via
		);
		const both = await Promise.allSettled(
			['a@example.test', 'b@example.test'].map((x) => removeAccount(x, state.db!, a.via))
		);
		expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
		expect(listAccounts(state.db!)).toHaveLength(1);
		expect(boxesLeft(state.db!)).toEqual([]);
	});

	it('gives two askers at once the same key of a new domain', async () => {
		state.db!.insert(mailDomain).values({ domain: 'k.test', createdAt: '2026-01-01' }).run();
		const [one, two] = await Promise.all([mailRows(state.db!), mailRows(state.db!)]);
		expect(one.domains[0].dkimKey).toBe(two.domains[0].dkimKey);
	});

	it('takes back its own change and leaves what others wrote meanwhile', async () => {
		const a = agentOf();
		await setUp(a);
		const at = '2026-01-01T00:00:00.000Z';
		const putBack = changeMailRows(state.db!, () => {
			state.db!.insert(mailDomain).values({ domain: 'mine.test', createdAt: at }).run();
			state.db!.update(mailAccount).set({ quotaMb: 5 }).run();
		});
		// a key made for it, a mailbox of a restore, a password changed since
		await mailRows(state.db!);
		const key = listDomains(state.db!).find((d) => d.domain === 'example.test')!.dkimKeyEnc;
		state
			.db!.insert(mailAccount)
			.values({
				address: 'r@example.test',
				domain: 'example.test',
				passwordHash: 'h',
				createdAt: at
			})
			.run();
		putBack();
		expect(listDomains(state.db!)).toMatchObject([{ domain: 'example.test', dkimKeyEnc: key }]);
		expect(listAccounts(state.db!).map((x) => [x.address, x.quotaMb])).toEqual([
			['r@example.test', null],
			['a@example.test', null]
		]);
	});

	it('starts again only when the domain of its notices goes', async () => {
		const a = agentOf();
		await setUp(a);
		await addDomain('posta.test', state.db!, a.via);
		await addDomain('gone.test', state.db!, a.via);
		expect(await removeDomain('gone.test', state.db!, a.via)).toEqual({});
		expect(deleted(a)).toEqual([
			expect.stringMatching(/\/config\/rspamd\/dkim\/gone\.test-atc\.private$/)
		]);
		await addAccount(
			{ address: 'b@posta.test', password: PASSWORD, quotaMb: null },
			state.db!,
			a.via
		);
		await removeAccount('a@example.test', state.db!, a.via);
		const { jobId } = await removeDomain('example.test', state.db!, a.via);
		await settled(jobId!, 5000);
		expect(a.verbs().at(-1)).toBe('up');
		expect(a.file('compose.yaml')).toContain('postmaster@posta.test');
	});

	it('writes nothing while switched off, and all of it at the next start', async () => {
		const a = agentOf();
		await setUp(a);
		await settled(switchMail(false, state.db!, a.via).id, 5000);
		const before = a.calls.length;
		await addDomain('posta.test', state.db!, a.via);
		expect(a.calls.length).toBe(before);
		await settled(switchMail(true, state.db!, a.via).id, 5000);
		expect(a.file('posta.test-atc.private')).toContain('PRIVATE KEY');
	});
});
