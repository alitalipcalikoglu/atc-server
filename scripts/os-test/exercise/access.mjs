// The firewall and SSH: every change, and its going back by itself.
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { must, sh, until } from '../kit.mjs';
import { logs, call, answers } from './shared.mjs';

export const access = {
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
	// before: the list of sums of a Node release was taken as it came from where the
	// archive comes from. Here the real gpgv reads the keys that came with this release, from where
	// the agent runs; without them nothing is installed.
	'a Node version for an app': async () => {
		const have = (await call('runtime.list')).runtimes.map((r) => r.version);
		let version = null;
		for (const range of ['20', '18', '22']) {
			const pick = (await call('runtime.resolve', { range })).version;
			if (pick && !have.includes(pick)) {
				version = pick;
				break;
			}
		}
		must(version, 'every version this would try is installed already');
		const keys = '/opt/atc-server/current/install/node-release-keys.gpg';
		must(existsSync(keys), 'the keys of Node releases did not come with the release');
		sh(`mv ${keys} ${keys}.away`);
		try {
			const without = await call('runtime.install', { version }).then(
				() => 'installed',
				(e) => e.message
			);
			must(/missing from this installation/.test(without), `without the keys: ${without}`);
			must(!(await call('runtime.list')).runtimes.some((r) => r.version === version), 'installed');
		} finally {
			sh(`mv ${keys}.away ${keys}`);
		}
		logs.length = 0;
		const r = await call('runtime.install', { version });
		must(
			logs.some((l) => /signed by .+ \([0-9A-F]{40}\)/.test(l)),
			`who signed is not said: ${logs.join(' | ')}`
		);
		must(sh(`${r.bin} --version`) === version, 'another version runs');
		must(sh(`stat -c %U ${r.bin}`) === 'root', 'the program is not of root');
		must(sh('ls /tmp | grep -c atc-node-sums || true') === '0', 'the check left its files behind');
		await call('runtime.remove', { version });
	},
	// before: a change that shut the administrator out stayed for good. With seconds in
	// place of minutes: the real timer of systemd, the real sshd and the real firewall.
	'a change nobody keeps': async () => {
		const env = '/etc/atc-server/agent.env';
		const before = readFileSync(env, 'utf8');
		const up = () =>
			until(
				() =>
					call('agent.ping').then(
						() => true,
						() => false
					),
				'the agent does not answer',
				40_000,
				500
			);
		const waits = (area) => sh(`systemctl is-active atc-undo-${area}.timer || true`) === 'active';
		// the going back has ended when it is written down; the settings read as before earlier than that
		const ended = (what) =>
			until(async () => (await call('ssh.config')).undone !== undefined, what, 40_000, 500);
		const held = () => sh('ufw show added | sort');
		writeFileSync(env, `${before.trimEnd()}\nATC_UNDO_SECONDS=8\n`);
		sh('systemctl restart atc-agent');
		await up();
		try {
			// not kept: SSH is back on its port, by the timer
			const set = await call('ssh.config.set', { port: 2222 });
			must(set.undo?.deadline, 'the new port is not on trial');
			must(answers(2222) === 'SSH-', 'no SSH answer on the new port');
			must(waits('ssh'), 'no timer of systemd waits');
			await ended('SSH did not go back to its port');
			must((await call('ssh.config')).port === 22, 'the settings still name the new port');
			must(answers(22) === 'SSH-', 'no SSH answer on the port it had');
			must(answers(2222) === 'refused', 'SSH still answers on the port nobody kept');
			const back = await call('ssh.config');
			must(back.undone?.ok && !back.undo, `how it ended: ${JSON.stringify(back.undone)}`);
			const told = (await call('agent.ping')).undone;
			must(
				told?.length === 1 && told[0].area === 'ssh',
				`the panel hears: ${JSON.stringify(told)}`
			);
			await call('undo.ack', { area: 'ssh' });
			must(!(await call('agent.ping')).undone, 'the panel hears it a second time');
			must((await call('ssh.config')).undone?.ok, 'the page no longer says what happened');

			// kept: it stays, and no timer waits
			await call('ssh.config.set', { port: 2222 });
			must((await call('undo.keep', { area: 'ssh' })).kept, 'nothing was kept');
			must(!waits('ssh'), 'the timer of a kept change still waits');
			await sleep(11_000);
			must(answers(2222) === 'SSH-', 'a change that was kept went back');
			must(!(await call('undo.keep', { area: 'ssh' })).kept, 'kept a second time');

			// the agent is down: the timer needs none
			await call('ssh.config.set', { port: 22 });
			await call('undo.keep', { area: 'ssh' });
			await call('ssh.config.set', { port: 2222 });
			sh('systemctl stop atc-agent');
			await until(
				() => answers(22) === 'SSH-',
				'SSH did not go back while the agent was down',
				40_000,
				500
			);
			sh('systemctl start atc-agent');
			await up();
			await ended('how it ended was not written down');
			must((await call('ssh.config')).undone.ok, 'it did not end well without the agent');
			await call('undo.ack', { area: 'ssh' });

			// the server restarted meanwhile (the timer is gone): done as the agent starts
			await call('ssh.config.set', { port: 2222 });
			sh('systemctl stop atc-agent atc-undo-ssh.timer');
			await sleep(10_000);
			must(answers(2222) === 'SSH-', 'went back with neither the timer nor the agent');
			sh('systemctl start atc-agent');
			await up();
			await ended('not done as the agent started');
			must(answers(22) === 'SSH-', 'the agent did not put SSH back as it started');
			await call('undo.ack', { area: 'ssh' });

			// The rules are back a moment before the operation has ended and its note is written: a
			// change made in between is refused, so the end is what is waited for.
			const over = async () => {
				const f = await call('firewall.status');
				return !f.undo && f.undone !== undefined;
			};
			// a rule that refuses, not kept: the firewall as it was
			const was = held();
			await call('firewall.rule.add', { action: 'deny', port: '34568', proto: 'tcp' });
			must((await call('firewall.status')).undo, 'the rule that refuses is not on trial');
			must(held().includes('34568'), 'the rule is not there');
			await until(
				async () => (await over()) && held() === was,
				'the firewall did not go back',
				40_000,
				500
			);
			must(sh('ufw status').includes('Status: active'), 'the firewall went off with the rule');
			must(
				!sh('iptables-save 2>/dev/null || true').includes('34568'),
				'the rule that went is still in force'
			);
			// taking away what lets in, and both together: back to what was kept last
			await call('firewall.rule.add', { action: 'allow', port: '34569', proto: 'tcp' });
			const open = held();
			const num = (await call('firewall.status')).rules.find((r) => r.to.startsWith('34569')).num;
			await call('firewall.rule.delete', { num });
			await call('firewall.rule.add', { action: 'deny', port: '34570', proto: 'tcp' });
			await until(
				async () => (await over()) && held() === open,
				'the two changes did not go back together',
				40_000,
				500
			);
			for (let r; (r = (await call('firewall.status')).rules.find((x) => /^34569/.test(x.to)));)
				await call('firewall.rule.delete', { num: r.num });
			await call('undo.keep', { area: 'firewall' });
			must(held() === was, 'the rules of the test are still there');

			// turning it on, not kept: off again; then on and kept
			await call('firewall.set', { active: false });
			await call('firewall.set', { active: true });
			must(sh('ufw status').includes('Status: active'), 'the firewall is not on');
			await until(
				async () => (await over()) && sh('ufw status').includes('Status: inactive'),
				'the firewall stayed on',
				40_000,
				500
			);
			await call('firewall.set', { active: true });
			must((await call('undo.keep', { area: 'firewall' })).kept, 'turning it on was not on trial');
			must(held() === was, 'the firewall is not as it was');
			await call('undo.ack', { area: 'firewall' });
		} finally {
			writeFileSync(env, before);
			sh('systemctl restart atc-agent');
			await up();
			for (const area of ['ssh', 'firewall']) await call('undo.keep', { area });
			if ((await call('ssh.config')).port !== 22) await call('ssh.config.set', { port: 22 });
			if (!(await call('firewall.status')).active) await call('firewall.set', { active: true });
		}
	},
	// before: an agent ended in the middle of a backup left the password of the
	// repository in its run folder, where nothing removed it until the server restarted
	'what an ended agent left behind': async () => {
		const run = '/run/atc-server';
		const left = ['restic-0123456789ab', 'disk-0123456789ab', 'disk-old-0123456789ab'];
		const lock = `${run}/restic-init-0123456789abcdef.lock`;
		for (const name of left)
			sh(`mkdir -m 700 ${run}/${name} && echo secret > ${run}/${name}/password`);
		sh(`touch ${lock}`);
		sh('systemctl restart atc-agent');
		await until(
			() =>
				call('agent.ping').then(
					() => true,
					() => false
				),
			'the agent does not answer',
			40_000,
			500
		);
		await until(
			() => left.every((name) => sh(`ls -d ${run}/${name} 2>/dev/null || true`) === ''),
			'the folders of the agent before are still there',
			40_000,
			500
		);
		must(sh(`ls ${lock}`) === lock, 'a lock file was taken for a work folder');
		sh(`rm -f ${lock}`);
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
	}
};
