// Runs inside a throw-away system (run.sh): asks the installed agent for every change that depends on
// the operating system and looks at the result. Never run it on a server in use.
import { setTimeout as sleep } from 'node:timers/promises';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { call as ask, guardPorts } from './agent.mjs';
import { must, sh, until } from './kit.mjs';
import { fromHere, fromOutside } from './outside.mjs';

if (!existsSync('/.dockerenv'))
	throw new Error('only for the containers of scripts/os-test/run.sh');
let logs = [];
const call = (op, params = {}) => ask(op, params, (line) => logs.push(line));
/** What answers on a port of this system: `SSH-` from sshd, `refused` from nothing. */
const answers = (port) =>
	sh(`bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port} && head -c 4 <&3' 2>/dev/null || echo refused`);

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
	// before: every line a step wrote was a frame to the panel, however fast they came and
	// whether or not the panel read them: the root agent's memory held what waited
	'a step that writes faster than it is read': async () => {
		logs = [];
		const rss = () => Number(sh('ps -o rss= -p "$(systemctl show -p MainPID --value atc-agent)"'));
		const before = rss();
		const r = await call('job.runSteps', {
			lockKey: 'os-test-flood',
			user: 'root',
			cwd: '/',
			env: {},
			path: [],
			steps: [
				{
					name: 'flood',
					cmd: 'bash',
					args: ['-c', 'yes "a line that says nothing new" | head -n 4000000; echo the-end'],
					timeoutMs: 120_000,
					okCodes: [0]
				}
			],
			stopOnError: true,
			output: 'log'
		});
		must(r.ok, 'the step did not end well');
		must(logs.at(-1) === 'the-end', `the last line is missing: ${logs.at(-1)}`);
		must(
			logs.some((l) => / lines left out: /.test(l)),
			'nothing says how many lines were left out'
		);
		must(logs.length < 200_000, `${logs.length} of 4000000 lines were sent`);
		// kilobytes: the agent holds a bounded part of what was written (130 MB)
		must(rss() - before < 60_000, `the agent grew by ${rss() - before} kB`);
		await call('agent.ping');
	},
	// before: the programs of root in front of a step had the application's variables;
	// the loader obeyed LD_PRELOAD in each of them. It complains once in every program that has it.
	'variables of an account in a job': async () => {
		sh('id atcenv >/dev/null 2>&1 || useradd --create-home --shell /bin/bash atcenv');
		const job = (steps) =>
			call('job.runSteps', {
				lockKey: 'os-test-env',
				user: 'atcenv',
				cwd: '/home/atcenv',
				env: { LD_PRELOAD: '/nonexistent/atc-os-test.so', ATC_Y: 'two words' },
				path: [],
				steps: steps.map((s) => ({ ...s, timeoutMs: 20_000, okCodes: [0] })),
				stopOnError: true
			});
		logs = [];
		await job([{ name: 'true', cmd: '/bin/true', args: [] }]);
		const complaints = logs.filter((l) => l.includes('LD_PRELOAD')).length;
		must(
			complaints === 1,
			`the loader was asked in ${complaints} programs, not in one: ${logs.join(' | ')}`
		);
		logs = [];
		await job([
			{
				name: 'show',
				cmd: 'bash',
				args: ['-c', 'unset LD_PRELOAD; echo "got:$(id -un):$ATC_Y:$HOME:$(id -G | wc -w)"']
			}
		]);
		must(
			logs.includes('got:atcenv:two words:/home/atcenv:1'),
			`the step did not get its account and variables: ${logs.join(' | ')}`
		);
		must(sh('ls /run/atc-server/env | wc -l') === '0', 'the file of the variables was left behind');
		must(sh('stat -c %a /run/atc-server/env') === '711', 'the folder of the variables is open');
	},
	// before: root opened an archive straight into its destination, through a link that
	// waited there under a name of the archive
	'archives into a folder with a link': async () => {
		const at = '/srv/atc-os-archive';
		sh(`rm -rf ${at} && mkdir -p ${at}/src/data ${at}/outside`);
		sh(`echo hi > ${at}/src/data/x.txt && echo top > ${at}/src/readme.txt`);
		sh(`cd ${at}/src && tar -czf ../a.tar.gz --no-recursion data/x.txt readme.txt`);
		sh(
			`command -v zip >/dev/null || apt-get install -y -qq zip; cd ${at}/src && zip -q ../a.zip data/x.txt readme.txt`
		);
		for (const name of ['a.tar.gz', 'a.zip']) {
			const open = () =>
				call('fs.extract', { archive: `${at}/${name}`, dest: `${at}/dest`, stripTop: false });
			sh(`rm -rf ${at}/dest && mkdir ${at}/dest && ln -s ${at}/outside ${at}/dest/data`);
			const refused = await open().then(
				() => 'opened',
				(e) => e.message
			);
			must(/conflict/.test(refused), `${name} was not refused: ${refused}`);
			must(sh(`ls -A ${at}/outside`) === '', `${name} was written through the link`);
			must(sh(`ls -A ${at}/dest`) === 'data', `${name} left its work behind`);
			sh(`rm ${at}/dest/data`);
			await open();
			must(sh(`cat ${at}/dest/data/x.txt`) === 'hi', `${name} was not opened`);
			must(
				sh(`ls -A ${at}/dest | sort | tr '\\n' ' '`) === 'data readme.txt',
				`${name}: more than the archive`
			);
			must(sh('ls -A /var/cache/atc-server/extracts') === '', `${name} left a note behind`);
		}
		sh(`rm -rf ${at}`);
	},
	// before: root changed files by their names; a link an application had put under a
	// name took the mode, or the content, to a file of the system. Through the real worker here.
	'files of an account through links': async () => {
		const at = '/srv/atc-os-held';
		sh(`rm -rf ${at} && mkdir -p ${at}/app/data/deep ${at}/system`);
		sh(
			`echo secret > ${at}/system/shadow && chmod 600 ${at}/system/shadow && chmod 700 ${at}/system`
		);
		sh(`echo a > ${at}/app/data/a.txt && echo b > ${at}/app/data/deep/b.txt`);
		sh(`ln -s ${at}/system/shadow ${at}/app/data/link && ln -s ${at}/system ${at}/app/data/dir`);
		await call('fs.chmod', { path: `${at}/app`, mode: 0o750, recursive: true });
		must(
			sh(`stat -c %a ${at}/app/data/a.txt ${at}/app/data/deep/b.txt ${at}/app/data/deep`) ===
				'750\n750\n750',
			'the tree did not get its mode'
		);
		must(
			sh(`stat -c %a ${at}/system ${at}/system/shadow`) === '700\n600',
			'a link took the mode out of the tree'
		);
		const top = await call('fs.chmod', {
			path: `${at}/app/data/dir`,
			mode: 0o777,
			recursive: true
		}).then(
			() => 'changed',
			(e) => e.message
		);
		must(sh(`stat -c %a ${at}/system`) === '700', `the mode went through a link: ${top}`);
		const wrote = await call('fs.write', { path: `${at}/app/data/link`, content: 'mine' }).then(
			() => 'written',
			(e) => e.message
		);
		must(sh(`cat ${at}/system/shadow`) === 'secret', `written through a link: ${wrote}`);
		await call('fs.write', { path: `${at}/app/data/new.txt`, content: 'new' });
		must(sh(`cat ${at}/app/data/new.txt`) === 'new', 'an ordinary file was not written');
		// a copy takes a link as the link it is, never what it points at
		await call('fs.transfer', { from: `${at}/app/data`, to: `${at}/app/copy`, move: false });
		must(
			sh(`readlink ${at}/app/copy/link`) === `${at}/system/shadow`,
			'the link was not copied as a link'
		);
		must(sh(`cat ${at}/app/copy/deep/b.txt`) === 'b', 'the copy lost a file');
		must(sh(`ls -A ${at}/system`) === 'shadow', 'the copy wrote into the folder of the link');
		sh(`rm -rf ${at}`);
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
		logs = [];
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

for (const [name, step] of Object.entries(steps)) {
	logs = [];
	try {
		await step();
		console.log(`OK   ${name}`);
	} catch (e) {
		process.exitCode = 1;
		console.log(`FAIL ${name}  (${e.message})\n${logs.slice(-8).join('\n')}`);
	}
	// a change to SSH or the firewall goes back unless it is kept: kept, so that it does not go back
	// in the middle of a later step ('a change nobody keeps' looks at the going back itself)
	for (const area of ['ssh', 'firewall']) await call('undo.keep', { area }).catch(() => undefined);
}
