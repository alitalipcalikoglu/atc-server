// Before the restart: applications, a git server of its own, stacks and a site on a container.
import { fromHere, fromOutside } from '../outside.mjs';
import { must, sh, until } from '../kit.mjs';
import { action, job, page, shows, site, upload, visit } from '../panel.mjs';
import {
	PROJECTS,
	GITEA,
	appZip,
	releases,
	ENGINES,
	data,
	answers,
	dumps,
	STACK,
	stackPage,
	suggested
} from './shared.mjs';

export const apps = {
	'app (zip)': async () => {
		const { id } = await action('/apps?/create', { name: 'zip-app', sourceKind: 'archive' });
		await action(`/apps/${id}?/env`, { env: 'GREETING=merhaba' });
		for (const v of ['v1', 'v2']) await upload(`/api/apps/${id}/archive?name=a.zip`, appZip(v));
		// before: the archive waited in a folder of the app's own, where the app's account
		// could change it for a link before root opened it
		const waits = '/var/cache/atc-server/deploy-uploads';
		must(
			sh(`stat -c '%a %U' ${waits} ${waits}/app-${id} | sort -u`) === '700 root',
			"the folder uploaded archives wait in is not root's alone"
		);
		must(sh(`ls -A ${waits}/app-${id}`) === '', 'an archive stayed behind after its deploy');
		// `|| true`: without the folder `ls` fails, which is what is wanted here
		must(
			sh(`ls -d /srv/apps/${id}/uploads 2>/dev/null || true`) === '',
			'the app has an uploads folder'
		);
		await site('zip-app', { kind: 'app', appId: id });
		await shows('zip-app.test', 'v2 merhaba true true');
		const old = (await releases(`/apps/${id}`)).at(-1);
		await job((await action(`/apps/${id}?/rollback`, { releaseDir: old.releaseDir })).jobId);
		await shows('zip-app.test', 'v1 merhaba true true');
		await action('/apps?/process', { id, action: 'stop' });
		must((await visit('zip-app.test')).status >= 500, 'a stopped app still answers');
		await action('/apps?/process', { id, action: 'start' });
		await shows('zip-app.test', 'v1 merhaba');
	},
	...Object.fromEntries(
		PROJECTS.map((p) => [
			p.id,
			async () => {
				// as a person would: read the repository first and take what it suggests, nothing else
				const source = { sourceKind: 'git', url: p.repo, branch: p.branch };
				const seen = await action('/apps?/inspect', source);
				const { id } = await action('/apps?/create', {
					name: p.id,
					...source,
					...suggested(seen)
				});
				const { jobId } = await action(`/apps/${id}?/deploy`);
				await job(jobId, 1_500_000);
				await site(p.id, { kind: 'app', appId: id });
				await shows(`${p.id}.test`, p.text);
				return `${p.repo.replace('https://github.com/', '')} ${(await releases(`/apps/${id}`))[0].commit?.slice(0, 8) ?? ''}`;
			}
		])
	),
	...Object.fromEntries(
		Object.keys(ENGINES).map((engine) => [
			engine,
			async () => {
				const { id, jobId } = await action('/databases?/create', { name: `os-${engine}`, engine });
				await job(jobId);
				const d = await data(id);
				await until(() => (d.write('kept'), true), `${engine} takes no data`, 90_000);
				await job((await action(`/databases/${id}?/dump`, { id })).jobId);
				d.write('lost');
				const dump = (await dumps(id)).find((x) => x.status === 'ok');
				await job((await action(`/databases/${id}?/restore`, { id, dumpId: dump.id })).jobId);
				await answers(id, 'kept');
			}
		])
	),
	// a Git server of one's own: Gitea on https with the company's own certificate authority, the
	// account added in the panel, and projects only it can give: a monorepo, a private submodule, LFS
	'own git server': async () => {
		const token = sh(
			`bash /src/scripts/os-test/gitea.sh ${GITEA.host} ${GITEA.port} /root/os-gitea`
		)
			.split('\n')
			.at(-1);
		// the panel reads the authorities of the system at its start
		sh('systemctl restart atc-panel');
		await until(() => page('/').then((p) => p.username), 'the panel does not answer', 120_000);
		await action('/apps?/addAccount', {
			provider: 'gitea',
			baseUrl: `https://${GITEA.host}:${GITEA.port}`,
			token
		});
		const account = (await page('/apps?tab=accounts')).accounts.find(
			(a) => a.baseUrl === `https://${GITEA.host}:${GITEA.port}`
		);
		must(account?.login === 'os', 'the Gitea account was not added');
		for (const p of GITEA.projects) {
			const { id } = await action('/apps?/create', {
				name: p.id,
				sourceKind: 'account',
				accountId: account.id,
				repo: `os/${p.repo}`,
				branch: 'main',
				...p.fields
			});
			await job((await action(`/apps/${id}?/deploy`)).jobId, 900_000);
			await site(p.id, { kind: 'app', appId: id });
			await shows(`${p.id}.test`, p.text);
		}
		// the apps have their copies: the server goes, so nothing of it is left at the end
		sh('docker rm -fv os-gitea');
	},
	'docker stack': async () => {
		const { jobId } = await action('/docker?/createStack', { name: 'os-stack', compose: STACK });
		if (jobId) await job(jobId);
		await until(() => stackPage().includes('nginx'), 'the stack does not answer');
		sh(`docker exec os-stack-web-1 sh -c 'echo kept > /usr/share/nginx/html/index.html'`);
		for (const verb of ['down', 'up', 'restart'])
			await job((await action('/docker?/stackVerb', { name: 'os-stack', verb })).jobId);
		await until(() => stackPage() === 'kept', 'the volume lost its data');
	},
	// before: a published port that names no address was open on every address of the
	// server, past the firewall, while the installation said such ports stay inside
	'ports of a stack': async () => {
		const compose = `services:
  web:
    image: nginx:alpine
    ports: ["18080:80", "0.0.0.0:18081:80"]
`;
		const { jobId } = await action('/docker?/createStack', { name: 'os-ports', compose });
		if (jobId) await job(jobId);
		await until(() => fromHere(18080) === '200', 'the port without an address does not answer');
		must(fromOutside(18080) === '000', 'a port without an address is open to the outside');
		// whoever writes 0.0.0.0 means it
		await until(() => fromOutside(18081) === '200', 'the port for every address is closed');
		must(
			sh('docker port os-ports-web-1 80/tcp').split('\n').sort().join() ===
				'0.0.0.0:18081,127.0.0.1:18080',
			`published as: ${sh('docker port os-ports-web-1 80/tcp')}`
		);
		await job(
			(await action('/docker?/deleteStack', { name: 'os-ports', removeVolumes: '1' })).jobId
		);
	},
	'site on a container': async () => {
		// no published port: the panel has to find the address, also after the container got a new one
		const bare = STACK.replace(/ +ports:.*\n/, '');
		const { jobId } = await action('/docker?/createStack', { name: 'os-inner', compose: bare });
		await job(jobId);
		await site('stack-site', { kind: 'container', container: 'os-inner/web', containerPort: '80' });
		await shows('stack-site.test', 'nginx');
		const verb = async (v) =>
			job((await action('/docker?/stackVerb', { name: 'os-inner', verb: v })).jobId);
		await verb('down');
		must((await visit('stack-site.test')).status === 503, 'a stopped container still answers');
		await verb('up');
		await shows('stack-site.test', 'nginx');
		await verb('update');
		// changed behind the panel's back
		sh('docker rm -f os-inner-web-1');
		await until(async () => (await visit('stack-site.test')).status === 503, 'not noticed');
		await verb('up');
		await shows('stack-site.test', 'nginx');
	}
};
