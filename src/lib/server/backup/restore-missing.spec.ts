// What a restore could not bring back is part of its outcome, not a line in a log.
// regression (analysis of 1.94.0): records were passed over and the restore ended as a full success
import {
	OTHER_KEY,
	call,
	db,
	saved,
	state,
	NOW,
	place,
	mailOf,
	run
} from './restore-item-testing.js';
import { describe, expect, it } from 'vitest';
import { encryptSecret } from '#lib/server/crypto.js';
import { pushSubscription, task, user, vpnDevice, vpnRule } from '#lib/server/db/schema.js';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import { follow, listJobs } from '#lib/server/platform/jobs.js';
import { setSetting } from '#lib/server/settings.js';
import * as m from '#lib/paraglide/messages.js';
import { restoreAll } from './restore-item.js';

const vpn = (publicKey: string, key?: string) => ({
	enabled: true,
	port: 51820,
	subnet: '10.8.0.0/24',
	endpoint: 'vpn.test',
	privateKeyEnc: encryptSecret('server-key', key),
	publicKey,
	dns: false
});
const phone = {
	id: 'd1',
	name: 'Phone',
	publicKey: 'P1',
	pskEnc: encryptSecret('psk', OTHER_KEY),
	address: '10.8.0.2',
	createdAt: NOW
};
/** The sentences of the last restore: of its record and of its job. */
const said = () => {
	const [last] = listRuns(1, db);
	const warnings = listJobs().flatMap((j) => j.warnings);
	return { status: last.status, error: last.error ?? '', warnings };
};

describe('what did not come back', () => {
	// review: with the port of SSH unread the usual one was taken for it, and a rule for the real one
	// came back and closed it
	it('keeps back every port rule while it is not known where SSH listens', async () => {
		setSetting('vpn', vpn('SAME', OTHER_KEY), saved);
		setSetting('vpn', vpn('SAME'), db);
		saved
			.insert(vpnRule)
			.values({ id: 'r1', kind: 'port', target: '2222/tcp', devices: null, createdAt: NOW })
			.run();
		state.call = (op, params, opts) =>
			op === 'firewall.status' ? Promise.resolve({ sshPorts: [] }) : call(op, params, opts);
		await place('panel', 'vpn');
		expect(db.select().from(vpnRule).all()).toEqual([]);
		expect(said().warnings).toEqual([m.restore_missing_vpn_ports({ names: '2222/tcp' })]);
		state.call = (op, params, opts) =>
			op === 'firewall.status' ? Promise.resolve({ sshPorts: [2222] }) : call(op, params, opts);
		await place('panel', 'vpn');
		expect(db.select().from(vpnRule).all()).toEqual([]);
	});

	it('names the devices of a VPN with another key, and the rules that are open now', async () => {
		setSetting('vpn', vpn('OLD', OTHER_KEY), saved);
		setSetting('vpn', vpn('NEW'), db);
		saved.insert(vpnDevice).values(phone).run();
		saved
			.insert(vpnRule)
			.values([
				{ id: 'r1', kind: 'ssh', target: 'ssh', devices: null, createdAt: NOW },
				{ id: 'r2', kind: 'panel', target: 'panel', devices: null, createdAt: NOW },
				{ id: 'r3', kind: 'port', target: '8080/tcp', devices: '["d1"]', createdAt: NOW }
			])
			.run();
		await place('panel', 'vpn');
		const expected = [
			m.restore_missing_vpn_key({ names: 'Phone' }),
			m.restore_missing_vpn_rules({ names: '8080/tcp' }),
			m.restore_missing_vpn_panel(),
			m.restore_missing_vpn_ssh()
		];
		expect(said()).toEqual({
			status: 'warning',
			error: expected.join(' '),
			warnings: expected
		});
	});

	it('names a device whose address belongs to another one here', async () => {
		setSetting('vpn', vpn('SAME', OTHER_KEY), saved);
		setSetting('vpn', vpn('SAME'), db);
		saved.insert(vpnDevice).values(phone).run();
		db.insert(vpnDevice)
			.values({ ...phone, id: 'd2', name: 'Laptop', publicKey: 'P2', pskEnc: encryptSecret('psk') })
			.run();
		await place('panel', 'vpn');
		expect(said().warnings).toEqual([m.restore_missing_vpn_address({ names: 'Phone' })]);
	});

	it('names tasks of an app that is not here', async () => {
		saved.$client.pragma('foreign_keys = OFF');
		saved
			.insert(task)
			.values({
				id: 't',
				name: 'Rapor',
				command: 'true',
				user: 'atc',
				appId: 'gone',
				cwd: '/tmp',
				schedule: '0 3 * * *',
				createdAt: NOW,
				updatedAt: NOW
			})
			.run();
		await place('panel', 'tasks');
		expect(said()).toMatchObject({
			status: 'warning',
			warnings: [m.restore_missing_tasks({ names: 'Rapor' })]
		});
	});

	it('names an alias whose address is a mailbox here, also after restoring everything', async () => {
		mailOf(saved, OTHER_KEY);
		mailOf(db);
		db.$client.exec(
			"UPDATE mail_alias SET source = 'x@b.test'; INSERT INTO mail_account (address, domain, password_hash, created_at) VALUES ('info@b.test','b.test','h','2026-12-01')"
		);
		saved.$client.close();
		const lines: string[] = [];
		const items = [{ kind: 'panel' as const, id: 'mail', name: 'Posta' }];
		const done = await follow(restoreAll(run, items, 'admin', {}), (l) => lines.push(l));
		const alias = m.restore_missing_alias({ name: 'info@b.test' });
		expect(done).toMatchObject({ missing: [alias] });
		expect(said().warnings).toEqual([alias]);
		expect(lines).toContain(m.restore_all_missing({ list: alias }));
	});

	it('counts the browsers that know another key of this server', async () => {
		const at = { createdAt: NOW, updatedAt: NOW };
		const who = { username: 'ali', passwordHash: 'h', ...at };
		const { id: userId } = saved.insert(user).values(who).returning().get();
		saved
			.insert(pushSubscription)
			.values({
				id: 's',
				userId,
				endpoint: 'https://push.test/1',
				p256dh: 'a',
				auth: 'b',
				createdAt: NOW
			})
			.run();
		setSetting('vapid_keys_enc', encryptSecret('{"publicKey":"old"}', OTHER_KEY), saved);
		setSetting('vapid_keys_enc', encryptSecret('{"publicKey":"new"}'), db);
		await place('panel', 'notifications');
		expect(said().warnings).toEqual([m.restore_missing_push({ count: 1 })]);
	});
});
