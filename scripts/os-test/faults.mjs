// What breaks while the panel works, on a system that disaster.sh filled: the agent, the panel and
// Docker die in the middle of a job, the network goes away, the database of the panel is held by
// somebody else. What was running goes on answering, whoever asked is told, and the same work
// succeeds afterwards.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { call, guardPorts } from './agent.mjs';
import { fromHere, fromOutside } from './outside.mjs';
import {
	action,
	job,
	page,
	read,
	run,
	shows,
	visit,
	backupJob,
	whenBackupsRest
} from './panel.mjs';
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
	const { jobId } = await whenBackupsRest(() => action('/backups?/run', { repos: repos[0].id }));
	return jobId;
};
// what a killed panel left half done is put right at its start, and the next one waits for that
const deploy = (id) =>
	until(() => action(`/apps/${id}?/deploy`).then((r) => r.jobId), `${id} takes no deploy`, 60_000);
/** The newest copy of the files in the repository of the lost server, and the folder it lies in. */
const newest = async () => {
	const { repos } = await page('/backups?tab=repository');
	const { id } = repos.find((r) => r.name === 'depot');
	const { snapshots } = await until(async () => {
		const p = await page(`/backups?tab=snapshots&repo=${id}`);
		return p.snapshots?.length > 0 && p;
	}, 'no snapshots');
	const files = snapshots.find((s) => s.tags.includes('files'));
	return { repo: id, snapshot: files.id, path: '/mnt/depot/atc' };
};
/**
 * Waits until the job `id` is seen at the wanted stage. By the clock alone, a fast machine was
 * past it, a slow one not there yet, and the check passed without having tried anything.
 */
const at = (id, seen, what) =>
	until(
		() => record(id)?.status === 'running' && seen(),
		`${id} is never at: ${what}`,
		120_000,
		50
	);
/**
 * The restic a job runs: started by the agent, with what the job is about in its command. By the name
 * alone, a look at the snapshots counted as the backup, and the fault came before the work did.
 */
const resticOf = (...words) => {
	const agent = sh('systemctl show atc-agent -p MainPID --value');
	const parents = new Map(
		sh('ps -eo pid=,ppid=')
			.split('\n')
			.map((l) => l.trim().split(/\s+/))
	);
	const ofAgent = (pid) => {
		for (let p = pid; p && p !== '1'; p = parents.get(p)) if (p === agent) return true;
		return false;
	};
	return sh('pgrep -x restic -a || true')
		.split('\n')
		.filter((l) => words.every((w) => l.split(' ').includes(w)))
		.map((l) => l.split(' ')[0])
		.filter(ofAgent);
};
/** The container of a database of the panel that dumps with a program of its own, and its processes. */
const dumped = () => {
	const row = ask(
		"select container_name name, db_user user, db_name db from database where engine = 'postgres' limit 1"
	);
	must(row?.name, 'no PostgreSQL to dump on this system');
	const user = row.user ?? 'postgres';
	return {
		name: row.name,
		pids: sh(`docker top ${row.name} -eo pid | tail -n +2`).split('\n').join(' '),
		sql: (text, more = '') =>
			sh(`docker exec ${more} ${row.name} psql -U ${user} -d ${row.db ?? user} -c "${text}"`)
	};
};
const releases = (app) => sh(`ls -1 /srv/apps/${app}/releases`).split('\n');
/** A release that was not there before has its modules, or some of them. */
const building = (app, before) => () =>
	releases(app).some(
		(r) => !before.releases.includes(r) && existsSync(`/srv/apps/${app}/releases/${r}/node_modules`)
	);
const release = (app) => sh(`readlink -f /srv/apps/${app}/current`);
const deploys = (app) =>
	ask('select count(*) n from deploy where target_kind = ? and target_id = ?', 'app', app).n;
/** A deploy that was cut short: said so, tried once, and the release from before it still runs. */
const cutShort = async (end, app, before) => {
	must(end.status === 'failed', `a deploy cut short ended as "${end.status}"`);
	must(release(app) === before.release, `${app} runs another release than before`);
	must(
		deploys(app) === before.deploys + 1,
		`${app}: ${deploys(app) - before.deploys} deploys, not 1`
	);
	const last = ask(
		'select status from deploy where target_kind = ? and target_id = ? order by id desc limit 1',
		'app',
		app
	);
	must(!['running', 'ok'].includes(last.status), `its record says "${last.status}"`);
	await until(
		() => releases(app).every((r) => before.releases.includes(r)),
		`${app}: the half-built release stays`
	);
};
const stateOf = (app) => ({
	release: release(app),
	releases: releases(app),
	deploys: deploys(app)
});
const EXPRESS = 'Hello from Render';

await run({
	'the agent is killed in the middle of a backup': async () => {
		const id = await backup();
		await at(id, () => resticOf('backup').length > 0, 'its restic at work');
		kill('atc-agent');
		const end = await ended(id);
		must(end.status === 'failed', `a backup cut short ended as "${end.status}"`);
		await agentBack();
		await shows('git-express.test', EXPRESS);
		must(sh('pgrep -x restic || true') === '', 'restic goes on without anybody who waits for it');
		await job(await backup());
		return `${end.status}: ${end.error ?? ''}`;
	},
	'the panel is killed in the middle of a deploy': async () => {
		const before = stateOf('git-express');
		const id = await deploy('git-express');
		await at(id, building('git-express', before), 'a half-built release');
		kill('atc-panel');
		must((await visit('git-express.test')).body.includes(EXPRESS), 'the app went with the panel');
		await panelBack();
		const end = await ended(id);
		await cutShort(end, 'git-express', before);
		await shows('git-express.test', EXPRESS);
		await job(await deploy('git-express'));
		await shows('git-express.test', EXPRESS);
		return `${end.status}: ${end.error ?? ''}`;
	},
	'both are killed at once in the middle of a deploy': async () => {
		const before = stateOf('git-sveltekit');
		const id = await deploy('git-sveltekit');
		await at(id, building('git-sveltekit', before), 'a half-built release');
		sh('kill -KILL $(systemctl show atc-panel atc-agent -p MainPID --value)');
		await panelBack();
		await agentBack();
		const end = await ended(id);
		await cutShort(end, 'git-sveltekit', before);
		await shows('git-sveltekit.test', 'SvelteKit');
		await job(await deploy('git-sveltekit'));
		return `${end.status}: ${end.error ?? ''}`;
	},
	'a database stands still during a backup': async () => {
		const db = dumped();
		sh(`kill -STOP ${db.pids}`);
		let end;
		try {
			end = await ended(await backup(), 300_000);
		} finally {
			sh(`kill -CONT ${db.pids}`);
		}
		must(end.status === 'failed', `a backup without a database ended as "${end.status}"`);
		await job(await backup());
		return `${end.status}: ${(end.error ?? '').slice(0, 160)}`;
	},
	'Docker stops in the middle of a backup': async () => {
		// a table somebody holds keeps the dump waiting until Docker is gone: a stop before the dumps
		// or after them would try nothing
		const db = dumped();
		db.sql('create table if not exists held_by_test (n int)');
		db.sql('begin; lock table held_by_test; select pg_sleep(600)', '-d');
		const id = await backup();
		await at(
			id,
			() => sh(`pgrep -af 'docker exec .*${db.name}.*pg_dump' || true`) !== '',
			'the dump'
		);
		sh('systemctl stop docker docker.socket');
		const end = await ended(id, 400_000);
		must(end.status === 'failed', `a backup without its databases ended as "${end.status}"`);
		await shows('git-express.test', EXPRESS);
		must((await page('/docker')).status?.running !== true, 'the page says that Docker runs');
		sh('systemctl start docker');
		// the containers live on without Docker, and so does the one that holds the table
		db.sql(
			"select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep(600)%' and pid <> pg_backend_pid()"
		);
		db.sql('drop table held_by_test');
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
	'the disk is full in the middle of a restore': async () => {
		const { repo, snapshot } = await newest();
		const at = '/var/lib/atc-server/restores';
		sh(`mkdir -p ${at}; mount -t tmpfs -o size=64k,mode=700 tmpfs ${at}`);
		let end;
		try {
			// refused at once is as good as failed: either way somebody is told
			end = await action('/backups?/restore', { repo, snapshot }).then(
				(r) => ended(r.jobId),
				(e) => ({ status: 'failed', error: e.message })
			);
		} finally {
			sh(`umount ${at}`);
		}
		must(end.status === 'failed', `a restore without room ended as "${end.status}"`);
		// refused for another reason it says nothing about a full disk
		must(
			/yeterli yer yok|no room for this work|no space left/i.test(end.error ?? ''),
			`not for want of room: ${end.error}`
		);
		await shows('git-express.test', EXPRESS);
		await backupJob('/backups?/restore', { repo, snapshot });
		return (end.error ?? '').slice(0, 160);
	},
	'the repository goes away in the middle of a restore': async () => {
		const { repo, snapshot, path } = await newest();
		// opened by the check before this one; the panel opens a copy once
		for (const r of (await page('/backups?tab=snapshots')).restores)
			await action('/backups?/deleteRestore', { id: r.id });
		const id = (await action('/backups?/restore', { repo, snapshot })).jobId;
		const own = await at(
			id,
			() => {
				const pids = resticOf('restore');
				return pids.length > 0 && pids.join(' ');
			},
			'its restic at work'
		);
		// held still for as long as the folder takes to go: so little is read in no time
		sh(`kill -STOP ${own}`);
		sh(`mv ${path} ${path}.gone`);
		let end;
		try {
			sh(`kill -CONT ${own}`);
			end = await ended(id);
		} finally {
			sh(`rm -rf ${path}; mv ${path}.gone ${path}`);
		}
		must(end.status === 'failed', `a restore without its repository ended as "${end.status}"`);
		await shows('git-express.test', EXPRESS);
		await backupJob('/backups?/restore', { repo, snapshot });
		return (end.error ?? '').slice(0, 160);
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
