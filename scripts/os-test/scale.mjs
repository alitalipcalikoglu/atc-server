// One step of scale.sh: brings the server to APPS applications and measures it.
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { action, page, read, run, shows, site, upload, visit } from './panel.mjs';
import { must, sh, zip } from './kit.mjs';

const APPS = Number(process.env.APPS);
/** As many deploys as one administrator might have going at once. */
const TOGETHER = 4;
const REST_S = 90;
const UNITS = ['atc-panel', 'atc-agent', 'pm2-root', 'caddy'];
const nameOf = (n) => `many-${String(n).padStart(3, '0')}`;

const cpuUsec = (unit) =>
	Number(
		/^usage_usec (\d+)/m.exec(
			readFileSync(`/sys/fs/cgroup/system.slice/${unit}.service/cpu.stat`, 'utf8')
		)[1]
	);
const mainMb = (unit) => {
	const pid = sh(`systemctl show -P MainPID ${unit}`);
	return Math.round(
		Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024
	);
};
async function took(path, times = 200) {
	const all = [];
	for (let i = 0; i < times; i++) {
		const from = performance.now();
		const { status } = await read(path);
		must(status === 200, `${path}: HTTP ${status}`);
		all.push(performance.now() - from);
	}
	all.sort((a, b) => a - b);
	const at = (share) => Math.round(all[Math.min(times - 1, Math.floor(times * share))]);
	return `${at(0.5)}/${at(0.95)}/${at(0.99)}/${at(1)}`;
}

await run({
	[`${APPS} applications`]: async () => {
		const there = new Set((await page('/apps')).apps.map((a) => a.name));
		const waiting = Array.from({ length: APPS }, (_, i) => nameOf(i + 1)).filter(
			(n) => !there.has(n)
		);
		const from = Date.now();
		let last = 0;
		const one = async () => {
			for (let name = waiting.shift(); name; name = waiting.shift()) {
				const at = Date.now();
				const { id } = await action('/apps?/create', {
					name,
					sourceKind: 'archive',
					startMode: 'command',
					startCommand: 'busybox httpd -f -p $PORT -h .'
				});
				await upload(
					`/api/apps/${id}/archive?name=a.zip`,
					zip(`/root/os-test/${name}`, { 'index.html': `this is ${name}` })
				);
				await site(name, { kind: 'app', appId: id });
				last = Date.now() - at;
			}
		};
		const made = waiting.length;
		await Promise.all(Array.from({ length: TOGETHER }, one));
		await shows(`${nameOf(APPS)}.test`, `this is ${nameOf(APPS)}`);
		return `${Math.round(((Date.now() - from) / 1000 / made) * 10) / 10} s each, the last one ${Math.round(last / 1000)} s`;
	},
	'every one answers': async () => {
		for (let n = 1; n <= APPS; n++) {
			const r = await visit(`${nameOf(n)}.test`);
			must(r.status === 200 && r.body.includes(nameOf(n)), `${nameOf(n)}: HTTP ${r.status}`);
		}
	},
	'at rest': async () => {
		await sleep(REST_S * 1000);
		const before = UNITS.map(cpuUsec);
		await sleep(60_000);
		return UNITS.map(
			(u, i) => `${u} ${mainMb(u)} MB ${((cpuUsec(u) - before[i]) / 600_000).toFixed(1)} %`
		).join(', ');
	},
	'pages, half, 95 %, 99 % and the slowest of 200 in ms': async () => {
		const id = (await page('/apps')).apps.at(-1).id;
		const out = [];
		for (const path of [
			'/',
			'/apps',
			'/sites',
			`/apps/${id}`,
			'/server',
			'/uptime',
			'/api/jobs',
			'/api/health'
		])
			out.push(`${path === `/apps/${id}` ? '/apps/[id]' : path} ${await took(path)}`);
		return out.join(', ');
	},
	'the loop of the panel': async () => {
		const p = await page('/server');
		return JSON.stringify(p, (k, v) =>
			typeof v === 'object' || /loopDelay/.test(k) ? v : undefined
		)
			.match(/"loopDelay\w+":[\d.]+/g)
			?.join(' ');
	}
});
