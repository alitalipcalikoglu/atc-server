// What a server holds when it is updated: `upgrade-data.mjs before` sets up an account, a site, an
// application with a setting of its own, a scheduled task and a notification channel on the release
// installed before; `upgrade-data.mjs after` finds each of them again on the release updated to, as
// they were, and deploys the application once more. Until the audit of 2026-12-23 the update tests
// updated an installation nobody had signed in to: a release that lost rows, or could not start
// over the records of the one before, passed them. Root, on a throw-away machine (the CI runner).
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { action, must, page, run, sh, shows, until, upload } from './panel.mjs';

const PASSWORD = 'Upgrade-2026-panel';
const node = '/opt/atc-server/runtime/node/bin/node';
const MARK = '/root/upgrade-data.json';
const TASK = 'kept through the update';
const CHANNEL = 'kept hook';

function zip(name, files) {
	const dir = `/root/upgrade-data/${name}`;
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const [file, text] of Object.entries(files)) writeFileSync(`${dir}/${file}`, text);
	rmSync(`${dir}.zip`, { force: true });
	sh(`cd ${dir} && zip -qr ../${name}.zip .`);
	return `${dir}.zip`;
}
const appZip = (version) =>
	zip(`app-${version}`, {
		'package.json': JSON.stringify({
			name: 'upgrade-data',
			version: '1.0.0',
			scripts: { start: 'node server.js' }
		}),
		'server.js': `require('http').createServer((q, r) => r.end('${version} ' + process.env.GREETING)).listen(process.env.PORT);\n`
	});
const site = (name, fields) =>
	action('/sites?/create', { name, domains: `${name}.test`, tls: 'none', ...fields });
const names = (list) => (list ?? []).map((x) => x.name);

const before = {
	setup: async () => {
		const out = sh(
			`cd /opt/atc-server/current && ${node} scripts/setup.mjs --print-setup-token; cat /var/lib/atc-server/setup-token`
		);
		await action('/setup?/token', { token: out.split('\n').at(-1).trim() });
		await action('/setup?/account', {
			username: 'upgrade',
			password: PASSWORD,
			confirm: PASSWORD
		});
		must((await page('/')).username === 'upgrade', 'not signed in after the setup');
	},
	'a site': async () => {
		const { id } = await site('up-site', { kind: 'static' });
		await upload(
			`/api/sites/${id}/archive?name=s.zip`,
			zip('site', { 'index.html': '<h1>kept by the update</h1>' })
		);
		await shows('up-site.test', 'kept by the update');
	},
	'an application': async () => {
		const { id } = await action('/apps?/create', { name: 'up-app', sourceKind: 'archive' });
		await action(`/apps/${id}?/env`, { env: 'GREETING=merhaba' });
		await upload(`/api/apps/${id}/archive?name=a.zip`, appZip('v1'));
		await site('up-app', { kind: 'app', appId: id });
		await shows('up-app.test', 'v1 merhaba');
		writeFileSync(MARK, JSON.stringify({ app: id }), { mode: 0o600 });
	},
	'a scheduled task': async () => {
		await action('/server?/taskSave', {
			name: TASK,
			command: 'echo kept',
			user: 'atc-task',
			cwd: '/tmp',
			schedule: '0 3 * * *',
			timeoutMin: '5',
			notify: 'never'
		});
		must(names((await page('/server?tab=tasks')).tasks?.tasks).includes(TASK), 'no task');
	},
	'a notification channel': async () => {
		await action('/notifications?/channelSave', {
			kind: 'webhook',
			name: CHANNEL,
			minSeverity: 'critical',
			enabled: 'true',
			events: 'agent.down',
			url: 'https://hooks.example.test/atc'
		});
		must(
			names((await page('/notifications?tab=channels')).channels).includes(CHANNEL),
			'no channel'
		);
	}
};

const after = {
	'the account': async () => {
		must(existsSync(MARK), 'nothing was set up before the update');
		const signedIn = await until(
			() => page('/').then((p) => p.username),
			'the panel does not answer',
			180_000
		);
		must(signedIn === 'upgrade', `signed in as ${signedIn}`);
	},
	'the site': () => shows('up-site.test', 'kept by the update', '/', 180_000),
	'the application': async () => {
		await shows('up-app.test', 'v1 merhaba', '/', 180_000);
		const { app } = JSON.parse(sh(`cat ${MARK}`));
		must(names((await page('/apps')).apps).includes('up-app'), 'the application is not listed');
		// the records of the release before carry a deploy of this one
		await upload(`/api/apps/${app}/archive?name=a.zip`, appZip('v2'));
		await shows('up-app.test', 'v2 merhaba');
	},
	'the scheduled task': async () => {
		const { tasks } = await page('/server?tab=tasks');
		const kept = tasks?.tasks.find((t) => t.name === TASK);
		must(kept, 'the task is gone');
		must(
			kept.schedule === '0 3 * * *' && kept.command === 'echo kept' && kept.enabled,
			`the task changed: ${JSON.stringify(kept).slice(0, 300)}`
		);
	},
	'the notification channel': async () => {
		const { channels } = await page('/notifications?tab=channels');
		const kept = (channels ?? []).find((c) => c.name === CHANNEL);
		must(kept, 'the channel is gone');
		must(kept.enabled, 'the channel was switched off');
	}
};

const steps = { before, after }[process.argv[2]];
if (!steps) {
	console.error('upgrade-data.mjs before|after');
	process.exit(2);
}
await run(steps, ['setup', 'the account']);
