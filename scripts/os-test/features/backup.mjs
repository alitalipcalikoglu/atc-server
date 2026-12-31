// Before the restart: a backup, a restore in place, and who owns the programs.
import { must, sh, until, zip } from '../kit.mjs';
import { action, job, page, shows, upload } from '../panel.mjs';
import { data, answers, dumps, stackPage, notRoots } from './shared.mjs';

export const backup = {
	backup: async () => {
		if (!(await page('/backups')).installed) await job((await action('/backups?/install')).jobId);
		const [repo] = (await page('/backups?tab=repository')).repos;
		const pg = await data('os-postgres');
		pg.write('in the backup');
		await job((await action('/backups?/run', { repos: repo.id })).jobId);
		const { snapshots } = await until(async () => {
			const p = await page('/backups?tab=snapshots');
			return p.snapshots?.length >= 5 && p;
		}, 'the files and four databases are not all in the repository');
		const files = snapshots.find((s) => s.tags.includes('files'));
		await job((await action('/backups?/restore', { repo: repo.id, snapshot: files.id })).jobId);
		const at = (await page('/backups?tab=snapshots')).restores[0].log.split('\n')[0];
		sh(
			`diff -r /etc/atc-server ${at}/etc/atc-server && cmp /etc/caddy/Caddyfile ${at}/etc/caddy/Caddyfile`
		);
		must(
			sh(`head -c 15 ${at}/var/lib/atc-server/backup/panel.db`) === 'SQLite format 3',
			'no panel database'
		);
		pg.write('after the backup');
		const db = snapshots.find((s) => s.tags.includes('db:os-postgres'));
		const pull = { repo: repo.id, snapshot: db.id, databaseId: 'os-postgres' };
		await job((await action('/backups?/pullDump', pull)).jobId);
		const dump = (await dumps('os-postgres')).find((d) => d.file.startsWith('restic-'));
		await job(
			(await action('/databases/os-postgres?/restore', { id: 'os-postgres', dumpId: dump.id }))
				.jobId
		);
		await answers('os-postgres', 'in the backup');
		await job((await action('/backups?/check', { repos: repo.id })).jobId);
	},
	'restore in place': async () => {
		const [opened] = (await page('/backups?tab=snapshots')).restores;
		const contents = `/backups/restores/${opened.id}`;
		const { items } = await page(contents);
		const blocked = items.filter((i) => i.blocked);
		must(blocked.length === 0, `cannot be restored: ${JSON.stringify(blocked)}`);
		const place = async (kind, id) =>
			job((await action(`${contents}?/place`, { kind, id })).jobId, 900_000);

		// things that changed since
		const zipSite = items.find((i) => i.kind === 'site' && i.name === 'zip-site').id;
		await upload(
			`/api/sites/${zipSite}/archive?name=s.zip`,
			zip('/root/os-test/site-later', { 'index.html': 'later' })
		);
		await shows('zip-site.test', 'later');
		await place('site', zipSite);
		await shows('zip-site.test', 'first');
		(await data('os-mariadb')).write('later');
		await place('database', 'os-mariadb');
		await answers('os-mariadb', 'kept');
		sh(`docker exec os-stack-web-1 sh -c 'echo later > /usr/share/nginx/html/index.html'`);
		await place('docker', 'stack:os-stack');
		await until(() => stackPage() === 'kept', 'the stack does not show what was in the backup');

		// things that are gone, with the sites that led to them
		const { sites } = await page('/sites');
		for (const name of ['zip-app', 'stack-site'])
			await action('/sites?/delete', { id: sites.find((x) => x.name === name).id });
		await action('/apps?/delete', { id: 'zip-app' });
		await place('app', 'zip-app');
		await shows('zip-app.test', 'v1 merhaba true true', '/', 120_000);
		const gone = { name: 'os-inner', removeVolumes: '1' };
		await job((await action('/docker?/deleteStack', gone)).jobId);
		await place('docker', 'stack:os-inner');
		await shows('stack-site.test', 'nginx');
		for (const e of ['postgres', 'valkey']) {
			await action(`/databases/os-${e}?/delete`, { id: `os-${e}` });
			await place('database', `os-${e}`);
		}
		await answers('os-postgres', 'in the backup');
		await answers('os-valkey', 'kept');
		const left = sh(
			'ls -d /var/lib/docker/atc-restore-* /srv/*/*.before-* /srv/*/*.restoring-* 2>/dev/null || true'
		);
		must(left === '', `left behind: ${left}`);
	},
	// before: Node's archives name an ordinary account (1001) as the owner of their files
	// and tar run by root kept it: that account owned the program the root agent runs
	"programs are root's": async () => {
		must(
			sh('ls /opt/atc-server/runtimes') !== '',
			'no app got a Node version: nothing was looked at'
		);
		must(notRoots() === '', `not root's: ${notRoots()}`);
		// as an installation made before the fix left them: the agent's next start puts it right
		sh('chown -R 1001:1001 /opt/atc-server/runtimes/node-* /opt/atc-server/runtime/node-*');
	}
};
