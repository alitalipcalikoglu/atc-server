// What breaks while the panel works, on a system that disaster.sh filled: the agent, the panel and
// Docker die in the middle of a job, the network goes away, the database of the panel is held by
// somebody else. What was running goes on answering, whoever asked is told, and the same work
// succeeds afterwards.
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { call, guardPorts } from './agent.mjs';
import { fromHere, fromOutside } from './outside.mjs';
import { action, job, page, read, run, shows, visit } from './panel.mjs';
import { must, sh, until } from './kit.mjs';

const Database = createRequire('/opt/atc-server/current/')('better-sqlite3');
const PANEL_DB = '/var/lib/atc-server/panel.db';
const ask = (sql, ...values) => {
	const db = new Database(PANEL_DB, { readonly: true });
	try {
		return db.prepare(sql).get(...values);
	} finally {
		db.close();
	}
};
const record = (id) => ask('select status, error from job where id = ?', id);
/** The end of a job as the panel wrote it down, also when it was started by a panel that is gone. */
const ended = (id, ms = 180_000) =>
	until(
		() => {
			const r = record(id);
			return r && r.status !== 'running' && r;
		},
		`job ${id} has no end`,
		ms
	);
const kill = (unit) => sh(`kill -KILL "$(systemctl show ${unit} -p MainPID --value)"`);
const panelBack = () =>
	until(
		async () => (await read('/api/health')).status === 200,
		'the panel does not come back',
		60_000
	);
const agentBack = () =>
	until(() => call('restic.status').then((s) => s.installed), 'the agent does not come back');
const backup = async () => {
	const { repos } = await page('/backups?tab=repository');
	return (await action('/backups?/run', { repos: repos[0].id })).jobId;
};
// what a killed panel left half done is put right at its start, and the next one waits for that
const deploy = (id) =>
	until(() => action(`/apps/${id}?/deploy`).then((r) => r.jobId), `${id} takes no deploy`, 60_000);
const running = (kind) =>
	until(
		() => ask('select id from job where kind = ? and status = ?', kind, 'running'),
		`${kind} does not begin`,
		20_000,
		100
	);
const EXPRESS = 'Hello from Render';

await run({
	'the agent is killed in the middle of a backup': async () => {
		const id = await backup();
		await running('backup.run');
		await sleep(1500);
		kill('atc-agent');
		const end = await ended(id);
		await agentBack();
		await shows('git-express.test', EXPRESS);
		must(sh('pgrep -x restic || true') === '', 'restic goes on without anybody who waits for it');
		await job(await backup());
		return `${end.status}: ${end.error ?? ''}`;
	},
	'the panel is killed in the middle of a deploy': async () => {
		const id = await deploy('git-express');
		await sleep(2500);
		kill('atc-panel');
		must((await visit('git-express.test')).body.includes(EXPRESS), 'the app went with the panel');
		await panelBack();
		const end = await ended(id);
		await shows('git-express.test', EXPRESS);
		await job(await deploy('git-express'));
		await shows('git-express.test', EXPRESS);
		return `${end.status}: ${end.error ?? ''}`;
	},
	'both are killed at once in the middle of a deploy': async () => {
		const id = await deploy('git-sveltekit');
		await sleep(4000);
		sh('kill -KILL $(systemctl show atc-panel atc-agent -p MainPID --value)');
		await panelBack();
		await agentBack();
		const end = await ended(id);
		await shows('git-sveltekit.test', 'SvelteKit');
		await job(await deploy('git-sveltekit'));
		return `${end.status}: ${end.error ?? ''}`;
	},
	'Docker stops in the middle of a backup': async () => {
		const id = await backup();
		await running('backup.run');
		sh('systemctl stop docker docker.socket');
		const end = await ended(id, 400_000);
		must(end.status === 'failed', `a backup without its databases ended as "${end.status}"`);
		await shows('git-express.test', EXPRESS);
		must((await page('/docker')).status?.running !== true, 'the page says that Docker runs');
		sh('systemctl start docker');
		await shows('stack-site.test', 'nginx', '/', 90_000);
		await until(
			async () => {
				await job(await backup());
				return true;
			},
			'no backup after Docker came back',
			240_000,
			5000
		);
		return `${end.status}: ${(end.error ?? '').slice(0, 160)}`;
	},
	'the network is gone during a deploy': async () => {
		sh(
			'iptables -I OUTPUT 1 -p tcp --dport 443 -j DROP; ip6tables -I OUTPUT 1 -p tcp --dport 443 -j DROP'
		);
		let end;
		const from = Date.now();
		try {
			end = await ended(await deploy('git-express'), 900_000);
		} finally {
			sh(
				'iptables -D OUTPUT -p tcp --dport 443 -j DROP; ip6tables -D OUTPUT -p tcp --dport 443 -j DROP'
			);
		}
		must(end.status === 'failed', `a deploy without a network ended as "${end.status}"`);
		await shows('git-express.test', EXPRESS);
		await job(await deploy('git-express'));
		return `failed after ${Math.round((Date.now() - from) / 1000)} s: ${(end.error ?? '').slice(0, 160)}`;
	},
	'somebody else holds the database of the panel': async () => {
		const held = new Database(PANEL_DB);
		held.exec('BEGIN IMMEDIATE');
		let answered;
		try {
			const from = Date.now();
			answered = (await visit('git-express.test')).status;
			must(answered === 200, `the app: HTTP ${answered}`);
			// reading goes on; how long the panel stands still is what is looked for
			await read('/api/health');
			const took = Date.now() - from;
			await sleep(20_000);
			must(took < 5000, `the panel took ${took} ms to answer`);
		} finally {
			held.exec('ROLLBACK');
			held.close();
		}
		await panelBack();
		await job(await deploy('git-express'));
	},
	'a port for the VPN alone stays closed': async () => {
		const port = 18084;
		const own = 18085;
		if (!(await call('firewall.status')).active) await call('firewall.set', { active: true });
		await call('undo.keep', { area: 'firewall' });
		await call('vpn.install');
		// on a network of both families: without it IPv6 ends at Docker's own program, behind ufw
		sh('docker network create --ipv6 --subnet fd77:214::/64 os-six');
		sh(
			`docker run -q -d --restart unless-stopped --name os-guarded --network os-six -p 0.0.0.0:${port}:80 -p '[::]:${port}:80' nginx:alpine`
		);
		// a program of the server itself, on every address of both families
		sh(
			`systemd-run -q --unit os-own ${process.execPath} -e "require('http').createServer((q, r) => r.end('own')).listen(${own}, '::')"`
		);
		await call('firewall.rule.add', { action: 'allow', port: String(own), proto: 'tcp' });
		const seen = () =>
			[
				[port, false],
				[port, true],
				[own, false],
				[own, true]
			].map(([p, v6]) => fromOutside(p, v6));
		await until(() => seen().every((s) => s === '200'), 'not open before the VPN has them', 60_000);
		await guardPorts([port], [own]);
		const closed = () => seen().every((s) => s === '000');
		must(closed(), `open to everyone: ${seen()}`);
		const events = {
			'ufw reload': 'ufw reload',
			'Docker started again': 'systemctl restart docker',
			'the container started again': 'docker restart os-guarded',
			'both at once': 'systemctl restart docker & ufw reload; wait',
			'the agent started again': 'systemctl restart atc-agent',
			'Docker after a killed agent':
				'kill -KILL "$(systemctl show atc-agent -p MainPID --value)"; systemctl restart docker'
		};
		const after = [];
		for (const [name, command] of Object.entries(events)) {
			sh(command);
			const from = Date.now();
			await until(() => fromHere(port) === '200', `${name}: the container is not back`, 60_000);
			await until(closed, `${name}: open to everyone`, 60_000);
			// and it stays so
			await sleep(3000);
			must(closed(), `${name}: open again: ${seen()}`);
			after.push(`${name} ${Math.round((Date.now() - from) / 1000)} s`);
		}
		await agentBack();
		sh('docker rm -f os-guarded; docker network rm os-six; systemctl stop os-own');
		return after.join(', ');
	},
	'nothing is left behind': async () => {
		const left = sh(
			'ls -d /srv/apps/*/releases/.staging* /srv/apps/*/*.restoring-* /var/cache/atc-server/deploy-uploads/*/* 2>/dev/null || true'
		);
		must(left === '', `left behind: ${left}`);
		must(ask(`select count(*) n from job where status = 'running'`).n === 0, 'a job runs for good');
		must(
			ask(`select count(*) n from deploy where status = 'running'`).n === 0,
			'a deploy runs for good'
		);
		must(ask('pragma integrity_check').integrity_check === 'ok', 'the database is damaged');
		const said = sh('atc doctor | grep -v "^OK" || true');
		return said.slice(0, 300);
	}
});
