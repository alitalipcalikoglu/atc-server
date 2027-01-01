import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { type Db } from '#lib/server/db/index.js';
import { copyServerSettings, putServerPart, ruleInput, serverCopyOf } from './server-copy.js';
import { testDb } from '#lib/server/db/db-testing.js';

const rule = (to: string, from = 'Anywhere', patch: Record<string, unknown> = {}) => ({
	num: 1,
	to,
	action: 'ALLOW',
	direction: 'IN',
	from,
	v6: false,
	comment: null,
	...patch
});
const firewall = {
	tool: 'ufw',
	installed: true,
	active: true,
	defaultIncoming: 'deny',
	defaultOutgoing: 'allow',
	sshPorts: [22],
	rules: [
		rule('22/tcp'),
		rule('22/tcp (v6)', 'Anywhere (v6)', { v6: true }),
		rule('5432/tcp', '10.0.0.0/8', { comment: 'db' }),
		rule('3306/tcp', 'Anywhere', { action: 'DENY' }),
		rule('8080/tcp', 'Anywhere', { comment: 'atc-vpn' }),
		rule('53', 'Anywhere', { direction: 'OUT' })
	]
};
const ssh = {
	port: 2222,
	ports: [2222],
	permitRootLogin: 'no',
	passwordAuthentication: false,
	pubkeyAuthentication: true
};
const f2b = {
	installed: true,
	active: true,
	config: { maxretry: 4, findtime: '10m', bantime: '1h', ignoreip: ['10.0.0.1'] },
	jails: []
};
const KEY =
	'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExampleEx ali@laptop';
const person = (name: string, uid: number) => ({
	name,
	uid,
	gid: uid,
	home: `/home/${name}`,
	shell: '/bin/bash',
	system: false
});
const root = { ...person('root', 0), home: '/root' };
const daemon = { ...person('www-data', 33), shell: '/usr/sbin/nologin', system: true };
const system = {
	timezone: 'Europe/Istanbul',
	swap: { totalBytes: 2 * 2 ** 30, usedBytes: 0, file: '/swapfile' },
	autoUpdates: { installed: true, enabled: true }
};
let calls: [string, unknown][];
let answers: Record<string, unknown>;
const agent: AgentLike = {
	call: (op: string, params: unknown) => {
		if (!/status$|^ssh\.config$|\.list$|^users\.groups$|^quota\.usage$|^system\.settings$/.test(op))
			calls.push([op, params]);
		const a = answers[op];
		return a instanceof Error ? Promise.reject(a) : Promise.resolve((a ?? { ok: true }) as never);
	}
} as AgentLike;
let db: Db;

beforeEach(() => {
	db = testDb();
	calls = [];
	answers = {
		'firewall.status': firewall,
		'ssh.config': ssh,
		'fail2ban.status': f2b,
		'users.list': { users: [root, person('ali', 1000), person('ayse', 1001), daemon] },
		'users.groups': { groups: [], sudo: true },
		'ssh.keys.list': {
			keys: [{ type: 'ED25519', fingerprint: 'SHA256:x', bits: 256, comment: 'a', line: KEY }]
		},
		'quota.status': { mount: '/', fstype: 'ext4', tools: true, state: 'on' },
		'quota.usage': { users: { ali: { usedKb: 10, limitKb: 2048 * 1024, files: 1 } } },
		'system.settings': system
	};
});

describe('server settings in a backup', () => {
	it('a part that cannot be read is left out when there is no earlier copy, and said', async () => {
		answers['ssh.config'] = new Error('agent down');
		const notes = await copyServerSettings(db, agent);
		expect(serverCopyOf(db)).toMatchObject({ ssh: null, fail2ban: { active: true } });
		expect(notes).toEqual(['ssh could not be read (agent down); there is no earlier copy of it']);
	});

	// regression: one slow answer wrote `null` over the only good copy, and the backup ended
	// "successful" without a line about it
	it('a part that cannot be read keeps the copy made last, with the time it was read', async () => {
		const first = new Date('2026-12-20T03:00:00.000Z');
		expect(await copyServerSettings(db, agent, first)).toEqual([]);
		const good = serverCopyOf(db)?.ssh;
		expect(good).not.toBeNull();
		answers['ssh.config'] = new Error('timeout');
		const notes = await copyServerSettings(db, agent, new Date('2026-12-21T03:00:00.000Z'));
		expect(notes).toEqual([
			'ssh could not be read (timeout); the copy of 2026-12-20T03:00:00.000Z stays'
		]);
		const copy = serverCopyOf(db);
		expect(copy?.ssh).toEqual(good);
		expect(copy?.readAt).toMatchObject({
			ssh: '2026-12-20T03:00:00.000Z',
			firewall: '2026-12-21T03:00:00.000Z'
		});
	});

	it('a tool that is really not installed empties its part', async () => {
		await copyServerSettings(db, agent);
		answers['fail2ban.status'] = { installed: false, active: false, config: null, jails: [] };
		expect(await copyServerSettings(db, agent)).toEqual([]);
		expect(serverCopyOf(db)?.fail2ban).toBeNull();
	});

	it('adds the missing firewall rules, blocking ones first, and removes none', async () => {
		await copyServerSettings(db, agent);
		answers['firewall.status'] = {
			...firewall,
			active: false,
			rules: [rule('22/tcp'), rule('81')]
		};
		const lines: string[] = [];
		await putServerPart(
			'firewall',
			serverCopyOf(db),
			{ emit: (l) => lines.push(l), missing: [] },
			agent
		);
		expect(calls).toEqual([
			['firewall.rule.add', { action: 'deny', port: '3306', proto: 'tcp' }],
			[
				'firewall.rule.add',
				{ action: 'allow', port: '5432', proto: 'tcp', from: '10.0.0.0/8', comment: 'db' }
			],
			['firewall.set', { active: true }]
		]);
		// one the panel has no form for is told, not dropped in silence
		expect(lines.some((l) => l.includes('ALLOW OUT 53'))).toBe(true);
		expect(lines.some((l) => l.includes('deneme süresinde'))).toBe(false);
	});

	// regression: settings from a backup are the ones most likely to shut somebody out of
	// another server; they wait to be kept like a change made by hand, and the job says so
	it('says that what it put back is on trial', async () => {
		await copyServerSettings(db, agent);
		const waiting = { deadline: '2026-12-24T10:10:00.000Z', armedAt: '2026-12-24T10:00:00.000Z' };
		const lines: string[] = [];
		answers['firewall.status'] = { ...firewall, rules: [rule('22/tcp')], undo: waiting };
		await putServerPart(
			'firewall',
			serverCopyOf(db),
			{ emit: (l) => lines.push(l), missing: [] },
			agent
		);
		expect(lines.filter((l) => l.includes('5 dakika deneme süresinde'))).toHaveLength(1);
		lines.length = 0;
		answers['ssh.config'] = { ...ssh, port: 22 };
		answers['ssh.config.set'] = { ...ssh, undo: waiting };
		await putServerPart(
			'ssh',
			serverCopyOf(db),
			{ emit: (l) => lines.push(l), missing: [] },
			agent
		);
		expect(lines.filter((l) => l.includes('10 dakika deneme süresinde'))).toHaveLength(1);
		// settings that shut nobody out are not on trial: nothing is said
		lines.length = 0;
		answers['ssh.config.set'] = { ...ssh };
		await putServerPart(
			'ssh',
			serverCopyOf(db),
			{ emit: (l) => lines.push(l), missing: [] },
			agent
		);
		expect(lines.some((l) => l.includes('deneme süresinde'))).toBe(false);
	});

	it('sends SSH only what differs; the agent refuses what would lock everybody out', async () => {
		await copyServerSettings(db, agent);
		answers['ssh.config'] = { ...ssh, port: 22 };
		await putServerPart('ssh', serverCopyOf(db), { emit: () => {}, missing: [] }, agent);
		expect(calls).toEqual([['ssh.config.set', { port: 2222, passwordAuthentication: false }]]);
		answers['ssh.config.set'] = new Error('nobody could sign in');
		await expect(
			putServerPart('ssh', serverCopyOf(db), { emit: () => {}, missing: [] }, agent)
		).rejects.toThrow('nobody');
	});

	it('needs fail2ban installed, and a copy at all', async () => {
		await copyServerSettings(db, agent);
		const copy = serverCopyOf(db);
		answers['fail2ban.status'] = { ...f2b, installed: false, config: null };
		await expect(
			putServerPart('fail2ban', copy, { emit: () => {}, missing: [] }, agent)
		).rejects.toThrow('fail2ban');
		expect(calls).toEqual([]);
		await expect(
			putServerPart('ssh', null, { emit: () => {}, missing: [] }, agent)
		).rejects.toThrow();
	});

	it('reads application profiles and refuses rules on an interface', () => {
		expect(ruleInput(rule('Web', 'Anywhere', { ports: '80,443/tcp|443/udp' }))).toEqual([
			{ action: 'allow', port: '80,443', proto: 'tcp' },
			{ action: 'allow', port: '443', proto: 'udp' }
		]);
		expect(ruleInput(rule('22/tcp on eth1'))).toBeNull();
		expect(ruleInput(rule('22/tcp', 'Anywhere on eth1'))).toBeNull();
	});

	// regression: the people who sign in, their keys and limits, the time zone, the swap and
	// the automatic patches are managed in the panel and were in no backup
	describe('the people who sign in and the system settings', () => {
		it('are in the copy: names, sudo, the keys themselves and the limits, never a password', async () => {
			await copyServerSettings(db, agent);
			const copy = serverCopyOf(db);
			expect(copy?.users).toEqual([
				{ name: 'root', sudo: true, keys: [KEY], limitMb: null },
				{ name: 'ali', sudo: true, keys: [KEY], limitMb: 2048 },
				{ name: 'ayse', sudo: true, keys: [KEY], limitMb: null }
			]);
			expect(copy?.system).toEqual({
				timezone: 'Europe/Istanbul',
				swapBytes: 2 * 2 ** 30,
				autoUpdates: true
			});
			expect(JSON.stringify(copy)).not.toMatch(/password"|\$6\$|\$y\$/);
		});

		it('are left out when they cannot be read, and the rest is copied', async () => {
			answers['users.list'] = new Error('agent down');
			answers['system.settings'] = new Error('agent down');
			await copyServerSettings(db, agent);
			expect(serverCopyOf(db)).toMatchObject({ users: null, system: null, ssh: { port: 2222 } });
		});

		it('add only who and what is missing here, and take nothing away', async () => {
			await copyServerSettings(db, agent);
			const copy = serverCopyOf(db);
			// on the new server: ali is there without sudo and without a limit, ayse is not
			answers['users.list'] = { users: [root, person('ali', 1000), person('veli', 1002)] };
			answers['users.groups'] = { groups: [], sudo: false };
			answers['quota.usage'] = { users: {} };
			const conflict = Object.assign(new Error('key already present'), { code: 'conflict' });
			const inner = agent.call.bind(agent);
			const there: AgentLike = {
				call: ((op: string, params: { user?: string }) => {
					if (op === 'ssh.keys.add' && params.user === 'root') {
						calls.push([op, params]);
						return Promise.reject(conflict);
					}
					return inner(op as never, params as never);
				}) as AgentLike['call']
			};
			const lines: string[] = [];
			await putServerPart('users', copy, { emit: (l) => lines.push(l), missing: [] }, there);
			expect(calls).toEqual([
				['ssh.keys.add', { user: 'root', key: KEY }],
				['users.setSudo', { name: 'ali', sudo: true }],
				['ssh.keys.add', { user: 'ali', key: KEY }],
				['quota.set', { user: 'ali', limitMb: 2048 }],
				['users.create', { name: 'ayse', home: '/home/ayse', shell: '/bin/bash', system: false }],
				['users.setSudo', { name: 'ayse', sudo: true }],
				['ssh.keys.add', { user: 'ayse', key: KEY }]
			]);
			// who is here and not in the backup is not touched; nobody gets a password
			expect(calls.some(([op]) => /delete|setPassword|keys\.remove/.test(op))).toBe(false);
			expect(lines.some((l) => l.includes('ayse oluşturuldu; parolası yok'))).toBe(true);
		});

		it('say so when the limits cannot be set because quota is off here', async () => {
			await copyServerSettings(db, agent);
			const copy = serverCopyOf(db);
			answers['quota.status'] = { mount: '/', fstype: 'ext4', tools: true, state: 'off' };
			const lines: string[] = [];
			await putServerPart('users', copy, { emit: (l) => lines.push(l), missing: [] }, agent);
			expect(calls.some(([op]) => op === 'quota.set')).toBe(false);
			expect(lines.some((l) => l.includes('Disk kotası bu sunucuda açık değil'))).toBe(true);
		});

		it('set the time zone and the patches as in the backup, swap only where there is none', async () => {
			await copyServerSettings(db, agent);
			const copy = serverCopyOf(db);
			await putServerPart('system', copy, { emit: () => {}, missing: [] }, agent);
			expect(calls).toEqual([]);
			answers['system.settings'] = {
				timezone: 'Etc/UTC',
				swap: { totalBytes: 512 * 2 ** 20, usedBytes: 0, file: '/swapfile' },
				autoUpdates: { installed: true, enabled: false }
			};
			await putServerPart('system', copy, { emit: () => {}, missing: [] }, agent);
			expect(calls).toEqual([
				['system.setTimezone', { timezone: 'Europe/Istanbul' }],
				['system.setAutoUpdates', { enabled: true }]
			]);
			calls = [];
			answers['system.settings'] = {
				timezone: 'Europe/Istanbul',
				swap: { totalBytes: 0, usedBytes: 0, file: null },
				autoUpdates: { installed: false, enabled: false }
			};
			await putServerPart('system', copy, { emit: () => {}, missing: [] }, agent);
			expect(calls).toEqual([['system.setSwap', { sizeBytes: 2 * 2 ** 30 }]]);
		});

		it('are not offered from a copy of before they were taken', async () => {
			await copyServerSettings(db, agent);
			const old = { ...serverCopyOf(db)!, users: undefined, system: undefined };
			await expect(
				putServerPart('users', old, { emit: () => {}, missing: [] }, agent)
			).rejects.toThrow();
			await expect(
				putServerPart('system', old, { emit: () => {}, missing: [] }, agent)
			).rejects.toThrow();
		});
	});
});
