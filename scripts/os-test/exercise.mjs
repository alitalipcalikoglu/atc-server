// Runs inside a throw-away system (run.sh): asks the installed agent for every change that depends on
// the operating system and looks at the result. Never run it on a server in use.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const sh = (command) => execSync(command, { encoding: 'utf8', shell: '/bin/bash' }).trim();
const must = (condition, what) => {
	if (!condition) throw new Error(what);
};

const steps = {
	// systemd-run of Ubuntu 26.04 replaced every ${…} in a script with nothing
	'scripts of jobs': async () => {
		logs = [];
		await call('job.runSteps', {
			lockKey: 'os-test',
			user: 'root',
			cwd: '/',
			env: { ATC_X: 'abcde' },
			path: [],
			steps: [
				{
					name: 'x',
					cmd: 'bash',
					args: ['-c', 'y=${ATC_X#ab}; echo "got:${y%e}:${none-default}"'],
					timeoutMs: 20_000,
					okCodes: [0]
				}
			],
			stopOnError: true
		});
		must(logs.includes('got:cd:default'), `the script was changed: ${logs.join(' | ')}`);
	},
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
	// off and on again: what was let in for one address stays so, a rule against SSH is named
	'firewall off and on': async () => {
		const ssh = async () =>
			(await call('firewall.status')).rules.filter((r) => /^22\b/.test(r.to) && !r.v6);
		sh('ufw --force delete allow 22/tcp');
		sh('ufw allow from 203.0.113.4 to any port 22 proto tcp');
		for (const active of [false, true]) await call('firewall.set', { active });
		const held = await ssh();
		must(held.length === 1 && held[0].from === '203.0.113.4', `SSH rules: ${JSON.stringify(held)}`);
		await call('firewall.set', { active: false });
		sh('ufw insert 1 deny 22/tcp');
		sh('ufw delete allow from 203.0.113.4 to any port 22 proto tcp');
		const refused = await call('firewall.set', { active: true }).then(
			() => '',
			(e) => String(e)
		);
		must(refused.includes('ufw delete deny 22/tcp'), `not refused: ${refused}`);
		sh('ufw --force delete deny 22/tcp');
		await call('firewall.set', { active: true });
		must((await ssh())[0]?.from === 'Anywhere', 'SSH is not open again');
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
	// regression: systemd refuses the sixth start of a unit in ten seconds. Where the socket takes
	// the service along a port change is two starts, so the third change in a row left SSH down
	'ssh settings changed over and over': async () => {
		const answers = (port) =>
			sh(
				`bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port} && head -c 4 <&3' 2>/dev/null || echo refused`
			);
		for (const port of [2222, 22, 2222, 22, 2222, 22]) {
			must((await call('ssh.config.set', { port })).port === port, `port ${port} is not set`);
			must(answers(port) === 'SSH-', `no SSH answer on ${port}`);
		}
		must(answers(2222) === 'refused', 'the old port is still open');
		// a setting other than the port is one start: six more, with a key so that root stays let in
		const before = (await call('ssh.config')).permitRootLogin;
		await call('ssh.keys.add', {
			user: 'root',
			key: sh('ssh-keygen -qt ed25519 -N "" -f /root/k-row <<<y; cat /root/k-row.pub')
		});
		try {
			for (const permitRootLogin of ['yes', 'prohibit-password', 'yes', 'prohibit-password', 'yes'])
				await call('ssh.config.set', { permitRootLogin });
			must((await call('ssh.config.set', { permitRootLogin: before })).permitRootLogin === before);
			must(answers(22) === 'SSH-', 'no SSH answer after the settings changed in a row');
		} finally {
			for (const f of ['/root/.ssh/authorized_keys', '/root/k-row', '/root/k-row.pub'])
				rmSync(f, { force: true });
		}
	},
	// a second port beside the panel's, and a setting that an earlier file decides
	'ssh on two ports': async () => {
		const other = '/etc/ssh/sshd_config.d/05-os-test.conf';
		writeFileSync(other, 'Port 2200\nPasswordAuthentication yes\n');
		try {
			const config = await call('ssh.config');
			must(
				[22, 2200].every((p) => config.ports.includes(p)),
				`ports: ${config.ports}`
			);
			const keyed = {
				user: 'root',
				key: sh('ssh-keygen -qt ed25519 -N "" -f /root/k <<<y; cat /root/k.pub')
			};
			await call('ssh.keys.add', keyed);
			const refused = await call('ssh.config.set', { passwordAuthentication: false }).then(
				() => '',
				(e) => String(e)
			);
			must(refused.includes('05-os-test.conf'), `not refused: ${refused}`);
			must((await call('ssh.config')).passwordAuthentication, 'the refused setting is in force');
			const [key] = (await call('ssh.keys.list', { user: 'root' })).keys;
			must(key, 'the added key is not listed');
			// no account has a password here: without this key nobody could get in, so it stays
			const last = await call('ssh.keys.remove', {
				user: 'root',
				fingerprint: key.fingerprint
			}).then(
				() => '',
				(e) => String(e)
			);
			must(last.includes('ssh_lockout'), `the last key was taken away: ${last}`);
		} finally {
			rmSync(other, { force: true });
			rmSync('/root/.ssh/authorized_keys', { force: true });
			sh('systemctl restart ssh');
		}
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
			await new Promise((r) => setTimeout(r, 1000));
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
