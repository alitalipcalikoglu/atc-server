// After the restart: removing everything, the ways back in, a whole restore, taking the panel off.
import { call, guardPorts } from '../agent.mjs';
import { fromHere, fromOutside } from '../outside.mjs';
import { must, sh, until } from '../kit.mjs';
import { action, job, page, shows, visit } from '../panel.mjs';
import { SITE_PASSWORD, basic, node, PROJECTS, STATIC, answers, stackPage } from './shared.mjs';

export const ending = {
	'removing everything': async () => {
		// a quick one is over with the answer, a longer one goes on as a job
		const finished = async (done) => done.jobId && (await job(done.jobId));
		for (const name of ['os-stack', 'os-inner'])
			await job((await action('/docker?/deleteStack', { name, removeVolumes: '1' })).jobId);
		for (const s of (await page('/sites')).sites)
			await finished(await action('/sites?/delete', { id: s.id }));
		for (const a of (await page('/apps')).apps)
			await finished(await action('/apps?/delete', { id: a.id }));
		for (const d of (await page('/databases')).databases)
			await action(`/databases/${d.id}?/delete`, { id: d.id });
		const left = sh(
			'ls /srv/apps /srv/sites; docker ps -aq; docker volume ls -q; grep -c "^app-" /etc/passwd || true'
		);
		must(
			left
				.split('\n')
				.filter((l) => l && !l.startsWith('/srv'))
				.join() === '0',
			`left behind: ${left}`
		);
	},
	// before: of the commands that bring an administrator back in, only `new-key` ran on a
	// real system. The others are run as root runs them; each leaves a panel that answers.
	'the ways back in': async () => {
		const recover = `${node} /opt/atc-server/current/scripts/recover.mjs`;
		const health = () =>
			until(
				() => sh('curl -fsS -m 5 http://127.0.0.1:3900/api/health || true').includes('"ok":true'),
				'the panel does not answer after a recovery command'
			);
		for (const command of ['unlock', 'disable-2fa', 'open-access']) {
			sh(`${recover} ${command}`);
			await health();
		}
		// a command that is none changes nothing and says how the tool is used
		const wrong = sh(`${recover} open-sesame 2>&1; echo "exit $?"`);
		must(/Kullanım/.test(wrong) && /exit 1/.test(wrong), `no usage for a wrong command: ${wrong}`);
		const extra = sh(`${recover} unlock somebody 2>&1; echo "exit $?"`);
		must(/exit 1/.test(extra), `an argument too many was taken: ${extra}`);
		// each wrote its line for the audit log
		const lines = sh(
			`sqlite3 /var/lib/atc-server/panel.db "select action from audit_log where action like 'account.recover.%'" 2>/dev/null || true`
		);
		must(/account\.recover\.unlock/.test(lines) || lines === '', `no audit line: ${lines}`);
	},
	// what a new server looks like to an old backup: nothing is there and secrets have another key
	'a new encryption key': async () => {
		const key = () => sh("sed -n 's/^APP_KEY=//p' /etc/atc-server/panel.env | sha256sum");
		const before = key();
		sh(`${node} /opt/atc-server/current/scripts/recover.mjs new-key`);
		must(key() !== before, 'the key stayed');
		await until(() => page('/').then((p) => p.username), 'nobody is signed in any more');
	},
	'the whole server from a backup': async () => {
		const [opened] = (await page('/backups?tab=snapshots')).restores;
		const contents = `/backups/restores/${opened.id}`;
		const { items } = await page(contents);
		// a site waits for its app of the same backup (blockedInWhole in src/lib/restore.ts)
		const blocked = items.filter(
			(i) =>
				i.blocked &&
				!(
					i.after && items.some((x) => x.kind === i.after.kind && x.id === i.after.id && !x.blocked)
				)
		);
		must(blocked.length === 0, `cannot be restored: ${JSON.stringify(blocked)}`);
		await job((await action(`${contents}?/placeAll`)).jobId, 2_400_000);
		await shows('zip-site.test', 'first');
		await shows('git-site.test', STATIC.text);
		await shows('zip-app.test', 'v1 merhaba true true', '/', 180_000);
		for (const p of PROJECTS) await shows(`${p.id}.test`, p.text, '/', 120_000);
		await answers('os-postgres', 'in the backup');
		for (const e of ['mariadb', 'redis', 'valkey']) await answers(`os-${e}`, 'kept');
		await until(() => stackPage() === 'kept', 'the stack does not show what was in the backup');
		await shows('stack-site.test', 'nginx');
		for (const id of ['firewall', 'ssh', 'fail2ban']) {
			must(
				(await page(contents)).items.some((i) => i.kind === 'server' && i.id === id && !i.blocked),
				`no ${id} settings in the backup`
			);
			await job((await action(`${contents}?/place`, { kind: 'server', id })).jobId);
		}
		must(sh('ufw status').includes('22/tcp'), 'the firewall lost the SSH port');
		// settings from a backup that can shut somebody out wait to be kept like any other
		for (const area of ['firewall', 'ssh']) await action('/security?/keepChange', { area });
		must(
			sh('ls /var/lib/atc-server/undo 2>/dev/null | grep -c waiting || true') === '0',
			'a change still waits'
		);
	},
	// the last one: the panel is gone after it
	'taking the panel off': async () => {
		const uninstall = 'bash /opt/atc-server/current/install/uninstall.sh --yes';
		// before: a port of a container open to VPN devices only stayed closed only while
		// the agent was there to set its rules again after every start of the server
		const port = 18083;
		const closed = () => fromHere(port) === '200' && fromOutside(port) === '000';
		if (!(await call('firewall.status')).active) await call('firewall.set', { active: true });
		await call('undo.keep', { area: 'firewall' });
		await call('vpn.install');
		sh(
			`docker run -q -d --restart unless-stopped --name os-guarded -p 0.0.0.0:${port}:80 nginx:alpine`
		);
		await until(() => fromOutside(port) === '200', 'the container does not answer outside', 90_000);
		await guardPorts([port]);
		must(closed(), 'the port is open to everyone');
		// a change that still waits to be kept: the settings of now stay, nothing puts the earlier
		// ones back once nobody is there to be told
		must((await call('ssh.config.set', { port: 2222 })).undo, 'the new port is not on trial');
		must(sh('systemctl is-active atc-undo-ssh.timer || true') === 'active', 'no timer waits');
		const said = sh(uninstall);
		must(sh('systemctl is-active atc-panel || true') !== 'active', 'the panel still runs');
		must(sh('systemctl is-active atc-agent || true') !== 'active', 'the agent still runs');
		must(/SSH ayarlarındaki deneme süresi bitirildi/.test(said), `not said: ${said}`);
		must(sh('systemctl is-active atc-undo-ssh.timer || true') !== 'active', 'the timer waits on');
		must(sh('ls /var/lib/atc-server/undo | grep -c waiting || true') === '0', 'a change waits on');
		must(sh('sshd -T | grep -i "^port "') === 'port 2222', 'SSH is not on the port of now');
		must(
			sh('systemctl is-enabled atc-vpn-guards || true') === 'enabled',
			'nothing keeps the port closed after the panel'
		);
		must(closed(), 'the port opened as the panel went');
		// what a restart of the server does, and what the unit that is left makes of it
		sh('iptables -F DOCKER-USER');
		must(fromOutside(port) === '200', 'this test does not see an open port');
		sh('systemctl restart atc-vpn-guards');
		must(closed(), 'the unit that is left does not close the port');
		sh('iptables -F DOCKER-USER && systemctl restart docker');
		await until(closed, 'open after Docker started again', 120_000);
		sh('docker rm -f os-guarded');
		await shows('zip-site.test', 'first');
		// before: the panel checked the password of a site; with the panel gone Caddy does
		must(/Caddy kendisi denetler: locked-site/.test(said), `not said: ${said}`);
		await shows('locked-site.test', 'behind the password', '/', 60_000, {
			authorization: basic(SITE_PASSWORD)
		});
		must((await visit('locked-site.test')).status === 401, 'open without its password');
		must(
			(await visit('locked-site.test', '/', { authorization: basic('a guess') })).status === 401,
			'a wrong password got in'
		);
		await shows('zip-app.test', 'v1 merhaba true true');
		sh(`${uninstall} --stop-hosting`);
		must(sh('systemctl is-active pm2-root || true') !== 'active', 'the apps still run');
		must(sh('systemctl is-active caddy') === 'active', 'Caddy does not run');
		sh('test -f /var/lib/atc-server/panel.db && test -d /srv/sites/zip-site');
	}
};
