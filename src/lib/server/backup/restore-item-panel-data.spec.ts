// The records of the panel put back: settings, checks, tasks, VPN, DNS, mailboxes, templates.
import {
	OTHER_KEY,
	state,
	world,
	call,
	db,
	saved,
	NOW,
	siteRow,
	panelStartsAgain,
	place,
	mailOf
} from './restore-item-testing.js';
import { describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { endInterruptedRestore } from './restore-journal.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import {
	dnsCert,
	mailAccount,
	mailAlias,
	mailDomain,
	setting,
	site,
	storeTemplate,
	task,
	taskRun,
	uptimeCheck,
	uptimeSample,
	vpnDevice,
	vpnRule,
	dnsAccount
} from '#lib/server/db/schema.js';
import { scheduledTasks, stopScheduler } from '#lib/server/platform/scheduler.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { eq } from 'drizzle-orm';

describe('panel data', () => {
	it('brings the settings back and leaves what is not in the backup', async () => {
		setSetting('app_name', 'Saved', saved);
		setSetting('app_name', 'Current', db);
		setSetting('server_note', 'kept', db);
		await place('panel', 'settings');
		const rows = Object.fromEntries(
			db
				.select()
				.from(setting)
				.all()
				.map((r) => [r.key, r.value])
		);
		expect(rows).toMatchObject({ app_name: '"Saved"', server_note: '"kept"' });
	});

	it('runs the daily jobs at the time that came back, without a restart', async () => {
		setSetting('nightly', { maintenance: '01:30', updateCheck: '02:40' }, saved);
		await place('panel', 'settings');
		const job = scheduledTasks().find((t) => t.name === 'maintenance.prune');
		expect(job?.expr).toBe('30 1 * * *');
		stopScheduler();
	});

	it('brings uptime checks back with a fresh state', async () => {
		saved
			.insert(uptimeCheck)
			.values({
				id: 'u1',
				targetKind: 'url',
				targetId: '',
				name: 'Shop',
				url: 'https://shop.test/',
				state: 'down',
				failures: 4,
				createdAt: NOW
			})
			.run();
		await place('panel', 'uptime');
		expect(db.select().from(uptimeCheck).get()).toMatchObject({
			id: 'u1',
			state: 'unknown',
			failures: 0
		});
	});

	// a check or task of the same id was deleted and made again: its history went with it
	it('keeps the history of checks and tasks this server already has', async () => {
		const check = {
			id: 'u1',
			targetKind: 'url' as const,
			targetId: '',
			name: 'Shop',
			url: 'https://shop.test/',
			createdAt: NOW
		};
		saved
			.insert(uptimeCheck)
			.values({ ...check, name: 'Shop (backup)', state: 'down', measuredAt: NOW, lastMs: 900 })
			.run();
		db.insert(uptimeCheck)
			.values({
				...check,
				state: 'up',
				failures: 0,
				measuredAt: '2026-12-20T00:00:00.000Z',
				lastMs: 12
			})
			.run();
		db.insert(uptimeSample).values({ checkId: 'u1', at: NOW, ok: true, ms: 12 }).run();
		const job = {
			id: 'nightly',
			name: 'Nightly',
			command: 'true',
			user: 'atc',
			appId: null,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			createdAt: NOW,
			updatedAt: NOW
		};
		saved
			.insert(task)
			.values({ ...job, command: 'echo restored', collectedUntil: NOW })
			.run();
		db.insert(task)
			.values({ ...job, collectedUntil: '2026-12-02T00:00:00.000Z' })
			.run();
		db.insert(taskRun).values({ taskId: 'nightly', inv: 'i1', ok: true, result: 'success' }).run();
		await place('panel', 'uptime');
		await place('panel', 'tasks');
		expect(db.select().from(uptimeCheck).get()).toMatchObject({
			name: 'Shop (backup)',
			state: 'up',
			// regression: from the backup, it made all measured since then a gap
			measuredAt: '2026-12-20T00:00:00.000Z',
			lastMs: 12
		});
		expect(db.select().from(uptimeSample).all()).toHaveLength(1);
		expect(db.select().from(task).get()).toMatchObject({
			command: 'echo restored',
			collectedUntil: '2026-12-02T00:00:00.000Z'
		});
		expect(db.select().from(taskRun).all()).toHaveLength(1);
	});

	// the records stayed changed when the server could not follow them
	it('puts the records back and applies the old state when the server refuses the new one', async () => {
		const vpn = (endpoint: string, key: string) => ({
			enabled: true,
			port: 51820,
			subnet: '10.8.0.0/24',
			endpoint,
			privateKeyEnc: key,
			publicKey: 'PUB',
			dns: false
		});
		setSetting('vpn', vpn('saved.test', encryptSecret('k', OTHER_KEY)), saved);
		saved
			.insert(vpnRule)
			.values({ id: 'r9', kind: 'port', target: '9000/tcp', devices: null, createdAt: NOW })
			.run();
		setSetting('vpn', vpn('here.test', encryptSecret('k')), db);
		db.insert(vpnDevice)
			.values({
				id: 'd1',
				name: 'Here',
				publicKey: 'P',
				pskEnc: encryptSecret('p'),
				address: '10.8.0.2',
				createdAt: NOW
			})
			.run();
		const applied: unknown[] = [];
		state.call = (op, params, opts) => {
			if (op !== 'vpn.apply') return call(op, params, opts);
			applied.push((params as { devices?: unknown[] }).devices);
			return applied.length === 1
				? Promise.reject(new Error('wg: address already in use'))
				: Promise.resolve({ active: true });
		};
		await expect(place('panel', 'vpn')).rejects.toThrow('address already in use');
		expect(getSetting('vpn', db)?.endpoint).toBe('here.test');
		expect(db.select().from(vpnRule).all()).toEqual([]);
		expect(db.select().from(vpnDevice).all()).toMatchObject([{ id: 'd1', name: 'Here' }]);
		// the old state was applied again
		expect(applied).toHaveLength(2);
	});

	it('brings tasks back, but not those of an app this server lacks', async () => {
		const row = (id: string, appId: string | null) => ({
			id,
			name: id,
			command: 'true',
			user: 'atc',
			appId,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			collectedUntil: NOW,
			createdAt: NOW,
			updatedAt: NOW
		});
		// the backup's own app is not needed here: only that this server has no app of that id
		saved.$client.pragma('foreign_keys = OFF');
		saved
			.insert(task)
			.values([row('plain', null), row('of-app', 'gone')])
			.run();
		await place('panel', 'tasks');
		expect(db.select().from(task).all()).toMatchObject([{ id: 'plain', collectedUntil: null }]);
		expect(world.calls).toContain('tasks.sync');
	});

	// regression: the steps of the panel's records were only named in the journal; after a power cut
	// the next start told the admin to look instead of putting them back
	it('puts the records of a part back at the next start when the panel ended in the middle', async () => {
		const row = (id: string) => ({
			id,
			name: id,
			command: 'true',
			user: 'atc',
			appId: null,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			collectedUntil: NOW,
			createdAt: NOW,
			updatedAt: NOW
		});
		db.insert(task).values(row('mine')).run();
		saved.insert(task).values(row('backup')).run();
		// the panel ends while systemd is told of the new tasks: the records are already written
		world.hang = (op) => op === 'tasks.sync';
		void place('panel', 'tasks').catch(() => undefined);
		await vi.waitFor(() =>
			expect(
				db
					.select({ id: task.id })
					.from(task)
					.all()
					.map((r) => r.id)
			).toContain('backup')
		);
		world.hang = null;
		panelStartsAgain();
		// written with the records: only the one the restore added
		const step = getSetting('restore_journal', db)?.steps[0];
		expect(step).toMatchObject({ op: 'panel', rows: [{ key: 'backup', before: null }] });
		// regression: taking back put the whole table back and deleted what another admin added meanwhile
		db.insert(task).values(row('theirs')).run();
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back).toEqual({ failed: [], look: [] });
		expect(
			db
				.select({ id: task.id })
				.from(task)
				.all()
				.map((r) => r.id)
				.sort()
		).toEqual(['mine', 'theirs']);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	// regression: the step was marked done with the records, before systemd heard of them: a failure
	// there was not taken back at the next start. And a task the restore added that an admin edited
	// since went with the rest
	it('takes a part back until the server follows it, and keeps an added record edited since', async () => {
		const row = (id: string) => ({
			id,
			name: id,
			command: 'true',
			user: 'atc',
			appId: null,
			cwd: '/tmp',
			schedule: '0 3 * * *',
			collectedUntil: NOW,
			createdAt: NOW,
			updatedAt: NOW
		});
		saved
			.insert(task)
			.values([row('added'), row('edited')])
			.run();
		world.hang = (op) => op === 'tasks.sync';
		void place('panel', 'tasks').catch(() => undefined);
		await vi.waitFor(() => expect(db.select().from(task).all()).toHaveLength(2));
		world.hang = null;
		panelStartsAgain();
		db.update(task).set({ schedule: '0 4 * * *' }).where(eq(task.id, 'edited')).run();
		// systemd does not answer while it is taken back: the step stays to do
		let syncs = 0;
		world.fail = (op) => op === 'tasks.sync' && syncs++ === 0;
		try {
			const first = await endInterruptedRestore({ db, agent: { call } as AgentLike });
			expect(first?.failed).toHaveLength(1);
		} finally {
			world.fail = null;
		}
		expect(getSetting('restore_journal', db)?.steps[0].done).toBeFalsy();
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back?.failed).toEqual([]);
		expect(db.select({ id: task.id, schedule: task.schedule }).from(task).all()).toEqual([
			{ id: 'edited', schedule: '0 4 * * *' }
		]);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	it('brings the VPN back without the rules that could lock the admin out', async () => {
		setSetting(
			'vpn',
			{
				enabled: true,
				port: 51820,
				subnet: '10.8.0.0/24',
				endpoint: 'vpn.test',
				privateKeyEnc: encryptSecret('server-key', OTHER_KEY),
				publicKey: 'PUB',
				dns: false
			},
			saved
		);
		saved
			.insert(vpnDevice)
			.values({
				id: 'd1',
				name: 'Phone',
				publicKey: 'P1',
				pskEnc: encryptSecret('psk', OTHER_KEY),
				address: '10.8.0.2',
				createdAt: NOW
			})
			.run();
		saved
			.insert(vpnRule)
			.values([
				{ id: 'r1', kind: 'ssh', target: 'ssh', devices: null, createdAt: NOW },
				{ id: 'r2', kind: 'panel', target: 'panel', devices: null, createdAt: NOW },
				{ id: 'r3', kind: 'port', target: '8080/tcp', devices: '["d1","gone"]', createdAt: NOW },
				// regression: written before the form refused them, they closed SSH and every site
				{ id: 'r4', kind: 'port', target: '22/tcp', devices: null, createdAt: NOW },
				{ id: 'r5', kind: 'port', target: '443/tcp', devices: null, createdAt: NOW }
			])
			.run();
		await place('panel', 'vpn');
		expect(decryptSecret(getSetting('vpn', db)!.privateKeyEnc)).toBe('server-key');
		expect(decryptSecret(db.select().from(vpnDevice).get()!.pskEnc)).toBe('psk');
		expect(db.select().from(vpnRule).all()).toMatchObject([{ id: 'r3', devices: '["d1"]' }]);
	});

	it('brings the DNS provider and the certificates of the sites here back, readable', async () => {
		db.insert(site)
			.values(siteRow({ domains: '["*.shop.test"]', tls: 'auto', enabled: true }))
			.run();
		saved
			.insert(dnsAccount)
			.values({
				id: 'cf',
				name: 'Cloudflare',
				kind: 'cloudflare',
				tokenEnc: encryptSecret('cf', OTHER_KEY),
				zones: '[]',
				checkedAt: '',
				createdAt: ''
			})
			.run();
		saved
			.insert(dnsCert)
			.values([
				{ name: '*.shop.test', keyEnc: encryptSecret('key', OTHER_KEY), createdAt: NOW },
				{ name: '*.elsewhere.test', keyEnc: encryptSecret('key', OTHER_KEY), createdAt: NOW }
			])
			.run();
		await place('panel', 'dns');
		expect(decryptSecret(db.select().from(dnsAccount).get()!.tokenEnc)).toBe('cf');
		const certs = db.select().from(dnsCert).all();
		expect(certs.map((c) => c.name)).toEqual(['*.shop.test']);
		expect(decryptSecret(certs[0].keyEnc!)).toBe('key');
	});

	it('brings mailboxes back, and keeps the key the DNS record of a domain is about', async () => {
		mailOf(saved, OTHER_KEY);
		db.insert(mailDomain)
			.values({ domain: 'a.test', dkimKeyEnc: encryptSecret('key here'), createdAt: NOW })
			.run();
		// here the address became an alias since, and another mailbox was made
		db.insert(mailAlias)
			.values({ source: 'ali@a.test', domain: 'a.test', target: 'b@c.test', createdAt: NOW })
			.run();
		db.insert(mailAccount)
			.values({ address: 'new@a.test', domain: 'a.test', passwordHash: 'h', createdAt: NOW })
			.run();
		await place('panel', 'mail');
		const key = (d: string) =>
			decryptSecret(
				db.select().from(mailDomain).where(eq(mailDomain.domain, d)).get()!.dkimKeyEnc!
			);
		expect([key('a.test'), key('b.test')]).toEqual(['key here', 'key']);
		expect(
			db
				.select()
				.from(mailAccount)
				.all()
				.map((a) => a.address)
				.sort()
		).toEqual(['ali@a.test', 'new@a.test', 'veli@b.test']);
		expect(
			db
				.select()
				.from(mailAlias)
				.all()
				.map((a) => a.source)
		).toEqual(['info@b.test']);
		// no mail server is set up here: the mailboxes wait for one
		expect(getSetting('mail', db)).toBeUndefined();
	});

	it('leaves the sending service alone when the records of the backup have none', async () => {
		mailOf(saved, OTHER_KEY);
		setSetting('mail', { ...getSetting('mail', saved)!, relay: null }, saved);
		const relay = { host: 'smtp.y.test', port: 587, user: 'u', passwordEnc: encryptSecret('p') };
		setSetting('mail', { hostname: 'mx.here.test', enabled: false, cert: null, relay }, db);
		await place('panel', 'mail');
		expect(getSetting('mail', db)).toMatchObject({ hostname: 'mx.here.test', relay });
	});

	it('brings own store templates back with their sources', async () => {
		db.insert(storeTemplate)
			.values({ id: 'kept', template: '{}', createdAt: NOW, updatedAt: NOW })
			.run();
		saved
			.insert(storeTemplate)
			.values({ id: 'wiki', template: '{}', source: '{"x":1}', createdAt: NOW, updatedAt: NOW })
			.run();
		await place('panel', 'templates');
		expect(
			db
				.select()
				.from(storeTemplate)
				.all()
				.map((t) => [t.id, t.source])
		).toEqual([
			['kept', null],
			['wiki', '{"x":1}']
		]);
	});
});
