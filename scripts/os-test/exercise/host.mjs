// Patches, language, users, fail2ban, quota, packages, Docker and the dependencies.
import { setTimeout as sleep } from 'node:timers/promises';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { guardPorts } from '../agent.mjs';
import { must, sh, until } from '../kit.mjs';
import { fromHere, fromOutside } from '../outside.mjs';
import { call } from './shared.mjs';

export const host = {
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
		// the jail follows the port
		await call('ssh.config.set', { port: 2222 });
		must(
			/^port\s*= 2222$/m.test(sh('cat /etc/fail2ban/jail.d/atc.local')),
			'the jail kept the port'
		);
		must(
			sh(
				'fail2ban-client get sshd action iptables-multiport port 2>/dev/null || fail2ban-client -d'
			).includes('2222'),
			'fail2ban itself kept the port'
		);
		await call('ssh.config.set', { port: 22 });
	},
	// real wrong passwords over the network: read from this system's own log, then refused
	'fail2ban bans': async () => {
		await call('fail2ban.config.set', {
			maxretry: 3,
			findtime: '10m',
			bantime: '1h',
			ignoreip: []
		});
		const from = '127.9.9.9';
		sh(
			`sed -i 's/^\\[sshd\\]$/[sshd]\\nignoreself = false/' /etc/fail2ban/jail.d/atc.local; sed -i 's#^ignoreip.*##' /etc/fail2ban/jail.d/atc.local; echo 'ignoreip = 192.0.2.1' >> /etc/fail2ban/jail.d/atc.local; fail2ban-client reload`
		);
		for (let i = 0; i < 5; i++)
			sh(
				`ssh -b ${from} -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 nobody-here@127.0.0.1 true 2>/dev/null || true`
			);
		let banned = [];
		for (let i = 0; i < 30 && !banned.includes(from); i++) {
			await sleep(1000);
			banned = (await call('fail2ban.status')).jails.find((j) => j.name === 'sshd').bannedIps;
		}
		must(banned.includes(from), `not banned: ${banned}`);
		await call('fail2ban.ban', { jail: 'sshd', ip: from, unban: true });
		await call('fail2ban.config.set', {
			maxretry: 5,
			findtime: '10m',
			bantime: '1h',
			ignoreip: []
		});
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
	'docker in another folder': async () => {
		mkdirSync('/etc/docker', { recursive: true });
		const file = '/etc/docker/daemon.json';
		const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
		writeFileSync(
			file,
			JSON.stringify({ ...JSON.parse(before ?? '{}'), 'data-root': '/srv/docker' })
		);
		execSync('systemctl restart docker');
		const root = sh("docker info -f '{{.DockerRootDir}}'");
		must(root === '/srv/docker', `Docker uses ${root}`);
		await call('docker.volume.create', { name: 'os-test' });
		const volume = (await call('docker.volumes')).volumes.find((v) => v.name === 'os-test');
		must(volume?.mountpoint?.startsWith('/srv/docker/'), `volume: ${JSON.stringify(volume)}`);
		if (before === null) rmSync(file);
		else writeFileSync(file, before);
		execSync('systemctl restart docker');
	},
	// before: a port open to VPN devices only was open to everyone when a container
	// published it (Docker lets its connections in before the firewall is asked), and when Docker or
	// the server started again the rules that close it were gone without anybody hearing of it
	'a port of a container for the VPN only': async () => {
		const port = 18082;
		const closed = () => fromHere(port) === '200' && fromOutside(port) === '000';
		if (!(await call('firewall.status')).active) await call('firewall.set', { active: true });
		await call('vpn.install');
		sh('docker rm -f os-guarded >/dev/null 2>&1 || true');
		sh(
			`docker run -q -d --restart unless-stopped --name os-guarded -p 0.0.0.0:${port}:80 nginx:alpine`
		);
		try {
			await until(
				() => fromOutside(port) === '200',
				'the container does not answer outside',
				90_000,
				500
			);
			await guardPorts([port]);
			must(closed(), `open to everyone: here ${fromHere(port)}, outside ${fromOutside(port)}`);
			let status = await call('vpn.status');
			must(
				status.guardsKnown && status.unguarded.length === 0,
				`what the agent says: ${JSON.stringify(status)}`
			);
			// what a restart of the server does to the rules: the port is open, and the agent says so
			sh('iptables -F DOCKER-USER');
			must(fromOutside(port) === '200', 'this test does not see an open port');
			status = await call('vpn.status');
			must(
				status.unguarded.some((g) => g.port === port),
				`nobody says that the port is open: ${JSON.stringify(status.unguarded)}`
			);
			// Docker starts again: the agent sets the rules again by itself
			sh('systemctl restart docker');
			await until(closed, 'not closed again after Docker started', 120_000, 500);
			must((await call('vpn.status')).unguarded.length === 0, 'the agent still calls it open');
			// the rule is taken away: open again, to everyone
			await guardPorts([]);
			await until(() => fromOutside(port) === '200', 'the port did not open again', 40_000, 500);
		} finally {
			sh('docker rm -f os-guarded >/dev/null 2>&1 || true');
			await call('vpn.remove').catch(() => undefined);
		}
		must(!sh('iptables -S DOCKER-USER').includes('atc-vpn'), 'rules of the VPN are left');
	},
	dependencies: async () => {
		const missing = (await call('deps.status', { refresh: false })).items
			.filter((i) => !i.installed)
			.map((i) => i.id);
		// restic comes with the installation: backups have no alternative to it
		must(missing.length === 0, `missing: ${missing}`);
	}
};
