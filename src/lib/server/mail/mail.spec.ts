import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { resetJobs, settled } from '#lib/server/jobs.js';
import { composeDangers } from '#lib/shared/compose-risk.js';
import { isMailAddress, mailDomainOf } from '#lib/mail.js';

const state = vi.hoisted(() => ({ db: null as Db | null, applied: [] as (string | undefined)[] }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<object>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/container-sites.js', async (orig) => ({
	...(await orig<object>()),
	followContainers: () => Promise.resolve()
}));
vi.mock('#lib/server/room.js', async (orig) => ({
	...(await orig<object>()),
	needRoom: () => Promise.resolve()
}));
vi.mock('#lib/server/sites.js', async (orig) => ({
	...(await orig<object>()),
	applyCaddy: () => {
		const s = getMail(state.db!);
		state.applied.push(s?.enabled ? s.hostname : undefined);
		return Promise.resolve([]);
	}
}));

import { stackWatch } from '#lib/server/stacks.js';
import { buildCaddyConfig, domainConflicts, servedNames } from '#lib/server/sites.js';
import { mailCompose, mailFiles } from './files.js';
import {
	certWait,
	installMail,
	mailState,
	removeMail,
	switchMail,
	syncMailCert
} from './service.js';
import { countAccounts, getMail, mailRows } from './store.js';

const PASSWORD = 'a long enough one';
const input = {
	hostname: 'mail.example.test',
	first: { address: 'a@example.test', password: PASSWORD }
};

/** Answers like an agent; `fail`: the operations it refuses. */
function agentOf(
	opts: { cert?: 'authority' | 'self'; fail?: (op: string, p: never) => boolean } = {}
) {
	const calls: { op: string; p: Record<string, unknown> }[] = [];
	const call = (op: string, p: Record<string, unknown>) => {
		calls.push({ op, p });
		if (opts.fail?.(op, p as never)) return Promise.reject(new Error(`${op} refused`));
		if (op === 'mail.cert.sync')
			return Promise.resolve({
				source: opts.cert ?? 'authority',
				notAfter: '2027-03-01T00:00:00.000Z',
				changed: true
			});
		if (op === 'docker.containers') return Promise.resolve({ containers: [] });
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
	state.db = createDb(':memory:');
	runMigrations(state.db);
	state.applied = [];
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
		postmaster: 'a@example.test',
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
			ENABLE_CLAMAV: '0'
		});
	});
	it('asks for nothing the agent refuses', () => {
		expect(composeDangers(parse(yaml), '/srv/stacks/atc-mail')).toEqual([]);
	});
	it('writes accounts, aliases and quotas, and an empty file instead of none', () => {
		const files = mailFiles({
			accounts: [
				{ address: 'a@x.test', passwordHash: '$argon2id$v=19$h', quotaMb: 500 },
				{ address: 'b@x.test', passwordHash: '$argon2id$v=19$i', quotaMb: null }
			],
			aliases: [{ source: 'info@x.test', target: 'a@x.test' }]
		});
		expect(files).toEqual({
			'postfix-accounts.cf':
				'a@x.test|{ARGON2ID}$argon2id$v=19$h\nb@x.test|{ARGON2ID}$argon2id$v=19$i\n',
			'postfix-virtual.cf': 'info@x.test a@x.test\n',
			'dovecot-quotas.cf': 'a@x.test:500M\n'
		});
		expect(mailFiles({ accounts: [], aliases: [] })['postfix-virtual.cf']).toBe('');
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
		expect(JSON.stringify([a.calls, mailRows(state.db!)])).not.toContain(PASSWORD);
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

	it('stays switched on in the panel when the container could not be taken away', async () => {
		const a = agentOf({ fail: (_op, p: { verb?: string }) => p.verb === 'down' });
		await done(await installMail(input, state.db!, a.via));
		expect(await done(switchMail(false, state.db!, a.via))).toBe('failed');
		expect(getMail(state.db!)?.enabled).toBe(true);
	});

	it('keeps the mailboxes at a removal unless they are to go, and starts again with them', async () => {
		const a = agentOf();
		await done(await installMail(input, state.db!, a.via));
		expect(await done(removeMail(false, state.db!, a.via))).toBe('ok');
		expect(getMail(state.db!)).toBeUndefined();
		expect(countAccounts(state.db!)).toBe(1);
		const again = await installMail({ hostname: 'mx.example.test', first: null }, state.db!, a.via);
		expect(await done(again)).toBe('ok');
		expect(a.file('postfix-accounts.cf')).toContain('a@example.test|');
		expect(await done(removeMail(true, state.db!, a.via))).toBe('ok');
		expect(a.calls.filter((c) => c.p.verb === 'down').at(-1)?.p.removeVolumes).toBe(true);
		expect(countAccounts(state.db!)).toBe(0);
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
