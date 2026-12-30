// The two halves of disaster.sh. `old`: the last backup of a server that will be lost, to a
// repository of its own. `new`: on an empty server, everything out of that repository.
import { call } from './agent.mjs';
import { action, job, page, run, shows, site, upload } from './panel.mjs';
import { must, sh, until, zip } from './kit.mjs';

const DEPOT = '/mnt/depot/atc';
const PASSWORD = 'The-depot-password-26';
const connect = async () => {
	await action('/backups?/connect', {
		where: 'folder',
		name: 'depot',
		path: DEPOT,
		password: PASSWORD,
		confirm: PASSWORD
	});
	return (await page('/backups?tab=repository')).repos.find((r) => r.name === 'depot');
};
const query = (sql) =>
	sh(
		`docker exec "$(docker ps -qf name=os-postgres)" sh -c 'psql -U "$POSTGRES_USER" -Atc "${sql}"'`
	);

const docker = {
	docker: async () => {
		await job((await action('/docker?/install')).jobId);
		if (!(await page('/backups')).installed) await job((await action('/backups?/install')).jobId);
	}
};

const fail2ban = async () => job((await action('/security?/f2bInstall')).jobId);

const old = {
	'what is set on the server': async () => {
		await fail2ban();
		await call('firewall.rule.add', {
			action: 'allow',
			port: '7777',
			proto: 'tcp',
			comment: 'mine'
		});
		await call('firewall.set', { active: true });
		await call('undo.keep', { area: 'firewall' });
	},
	'the last backup': async () => {
		sh(`mkdir -p ${DEPOT}`);
		const repo = await connect();
		await job((await action('/backups?/run', { repos: repo.id })).jobId);
		return sh(`du -sh ${DEPOT} | cut -f1`);
	}
};

let contents = '';
const fresh = {
	'the repository on the new server': async () => {
		must((await page('/apps')).apps.length === 0, 'the new server is not empty');
		const repo = await connect();
		const { snapshots } = await until(async () => {
			const p = await page(`/backups?tab=snapshots&repo=${repo.id}`);
			return p.snapshots?.length > 0 && p;
		}, 'no snapshots of the lost server');
		const files = snapshots.find((s) => s.tags.includes('files'));
		await job((await action('/backups?/restore', { repo: repo.id, snapshot: files.id })).jobId);
		const [opened] = (await page('/backups?tab=snapshots')).restores;
		contents = `/backups/restores/${opened.id}`;
	},
	'everything in it': async () => {
		const { items } = await page(contents);
		const blocked = items.filter((i) => i.blocked && !i.after);
		must(blocked.length === 0, `cannot be restored: ${JSON.stringify(blocked)}`);
		await job((await action(`${contents}?/placeAll`)).jobId, 2_400_000);
		return `${items.length} items`;
	},
	'the sites and the apps answer': async () => {
		await shows('zip-site.test', 'first');
		await shows('git-site.test', 'Mozilla is cool');
		// with the variable the app was given, which only its own key opened
		await shows('zip-app.test', 'v1 merhaba true true', '/', 180_000);
		await shows('git-express.test', 'Hello from Render', '/', 180_000);
		await shows('git-sveltekit.test', 'SvelteKit', '/', 180_000);
		await shows('stack-site.test', 'nginx');
	},
	'the settings of the server': async () => {
		await fail2ban();
		for (const id of ['firewall', 'ssh', 'fail2ban'])
			await job((await action(`${contents}?/place`, { kind: 'server', id })).jobId);
		for (const area of ['firewall', 'ssh']) await action('/security?/keepChange', { area });
		const firewall = sh('ufw status');
		for (const port of ['22/tcp', '7777/tcp'])
			must(firewall.includes(port), `the firewall does not let ${port} in: ${firewall}`);
		must(sh('systemctl is-active fail2ban') === 'active', 'fail2ban does not run');
	},
	// more than being there: what was brought back is worked with
	'the app takes a new release': async () => {
		await upload(
			'/api/apps/zip-app/archive?name=a.zip',
			zip('/root/os-test/app-v3', {
				'package.json': JSON.stringify({
					name: 'os-test',
					version: '3.0.0',
					scripts: { start: 'node server.js' }
				}),
				'server.js': `require('http').createServer((q, r) => r.end('v3 ' + process.env.GREETING)).listen(process.env.PORT);`
			})
		);
		await shows('zip-app.test', 'v3 merhaba', '/', 120_000);
	},
	'the database takes data and is backed up': async () => {
		query('create table later(v int); insert into later values (7)');
		must(query('select v from later') === '7', 'the database does not keep what is written');
		await job((await action('/databases/os-postgres?/dump', { id: 'os-postgres' })).jobId);
	},
	'a new site and a backup of the new server': async () => {
		await site('new-site', { kind: 'static' });
		const { repos } = await page('/backups?tab=repository');
		await job((await action('/backups?/run', { repos: repos.map((r) => r.id).join() })).jobId);
	}
};

await run({ docker, old, new: fresh }[process.argv[2]]);
