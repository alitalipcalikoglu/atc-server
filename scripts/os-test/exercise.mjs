// Runs inside a throw-away system (run.sh): asks the installed agent for every change that depends on
// the operating system and looks at the result. Never run it on a server in use.
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';

if (!existsSync('/.dockerenv'))
	throw new Error('only for the containers of scripts/os-test/run.sh');
let logs = [];
const call = (op, params = {}) =>
	new Promise((resolve, reject) => {
		const socket = connect('/run/atc-server/agent.sock');
		let rest = '';
		socket.on('error', reject);
		socket.on('connect', () => socket.write(JSON.stringify({ id: 'x', op, params }) + '\n'));
		socket.on('data', (data) => {
			const lines = (rest + data).split('\n');
			rest = lines.pop();
			for (const line of lines) {
				const frame = JSON.parse(line);
				if (frame.event === 'log') logs.push(frame.data.line);
				if (!('ok' in frame)) continue;
				socket.end();
				if (frame.ok) resolve(frame.result);
				else reject(new Error(`${op}: ${JSON.stringify(frame.error)}`));
			}
		});
	});
const sh = (command) => execSync(command, { encoding: 'utf8' }).trim();
const must = (condition, what) => {
	if (!condition) throw new Error(what);
};

const steps = {
	firewall: async () => {
		await call('firewall.set', { active: true });
		const rules = (await call('firewall.status')).rules.map((r) => r.to).join(' ');
		must(/\b22\b/.test(rules) && /\b443\b/.test(rules), `SSH and web are not open: ${rules}`);
		const rule = { action: 'allow', port: '34567', proto: 'tcp', comment: 'os test' };
		await call('firewall.rule.add', rule);
		const mine = async () =>
			(await call('firewall.status')).rules.find((r) => r.to.startsWith('34567'));
		must(await mine(), 'the new rule is not listed');
		for (let r = await mine(); r; r = await mine())
			await call('firewall.rule.delete', { num: r.num });
	},
	'ssh port': async () => {
		const listens = (port) =>
			sh('ss -tlnH')
				.split('\n')
				.some((l) => l.includes(`:${port} `));
		for (const port of [2222, 22]) {
			must((await call('ssh.config.set', { port })).port === port, `port ${port} is not set`);
			must(listens(port), `nothing listens on ${port}`);
			must(
				sh(`exec 3<>/dev/tcp/127.0.0.1/${port}; head -c 4 <&3`.replace(/^/, "bash -c '") + "'") ===
					'SSH-',
				`no SSH answer on ${port}`
			);
		}
		must(!listens(2222), 'the old port is still open');
	},
	'automatic patches': async () => {
		for (const enabled of [false, true]) {
			await call('system.setAutoUpdates', { enabled });
			must((await call('system.settings')).autoUpdates.enabled === enabled, `not ${enabled}`);
		}
		await call('system.setPatchTime', { time: '03:30', reboot: true, rebootTime: '05:00' });
		const auto = (await call('system.settings')).autoUpdates;
		must(auto.time === '03:30' && auto.autoReboot && auto.rebootTime === '05:00', 'time not kept');
	},
	'support dates': async () =>
		must((await call('system.settings')).identity.supportEnd, 'end of support is unknown'),
	language: async () => {
		await call('system.setLocale', { locale: 'tr_TR.UTF-8' });
		must(sh('localectl status').includes('tr_TR.UTF-8'), 'language not set');
		must(/^tr_TR\.utf8$/im.test(sh('locale -a')), 'language not generated');
	},
	users: async () => {
		const name = 'atcostest';
		await call('users.create', { name, home: `/home/${name}`, shell: '/bin/bash', system: false });
		await call('users.setSudo', { name, sudo: true });
		must(sh(`su ${name} -c 'id -nG'`).split(' ').length === 2, 'not in the admin group');
		await call('users.delete', { name, removeHome: true });
	},
	fail2ban: async () => {
		await call('fail2ban.install');
		// again while the service may still be starting
		execSync('systemctl restart fail2ban');
		await call('fail2ban.install');
		const { active, jails } = await call('fail2ban.status');
		must(active && jails.some((j) => j.name === 'sshd'), 'the SSH jail does not run');
	},
	quota: async () => {
		// a container cannot remount its root: the panel says so and changes nothing
		const before = sh('cat /etc/fstab 2>/dev/null || true');
		const status = await call('quota.status');
		must(
			status.state === 'unsupported' && status.reason === 'container',
			`quota status: ${JSON.stringify(status)}`
		);
		const refused = await call('quota.enable').then(
			() => false,
			(e) => /conflict/.test(String(e))
		);
		must(refused, 'quota.enable did not refuse inside a container');
		must(sh('cat /etc/fstab 2>/dev/null || true') === before, '/etc/fstab changed');
	},
	packages: async () => {
		await call('packages.updates', { refresh: true });
		await call('packages.upgrade', {});
		const left = (await call('packages.updates')).packages.length;
		must(left === 0, `${left} updates are left`);
	},
	docker: async () => {
		await call('docker.install');
		must((await call('docker.status')).running, 'Docker does not run');
	},
	dependencies: async () => {
		const missing = (await call('deps.status', { refresh: false })).items
			.filter((i) => !i.installed)
			.map((i) => i.id);
		// restic comes with the installation: backups have no alternative to it
		must(missing.length === 0, `missing: ${missing}`);
	}
};

for (const [name, step] of Object.entries(steps)) {
	logs = [];
	try {
		await step();
		console.log(`OK   ${name}`);
	} catch (e) {
		process.exitCode = 1;
		console.log(`FAIL ${name}  (${e.message})\n${logs.slice(-8).join('\n')}`);
	}
}
