// An update of the panel in 1 GB: one that does not fit, one that came built, one with swap.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { must, sh, until } from '../kit.mjs';
import { page, shows } from '../panel.mjs';
import { APP_P95_MS, MB, cgroup, event, restarts, visitor, heldNow } from './watch.mjs';

/**
 * The same source as the next release: what an update builds on the server. `built`: as it comes from
 * GitHub, with its packages and its build (here those of the release that runs).
 */
function nextRelease(dir, built) {
	sh(`rm -rf ${dir} && cp -a ${built ? '/opt/atc-server/current/.' : '/src'} ${dir}`);
	const was = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).version;
	const [major, minor, patch] = was.split('.').map((n) => parseInt(n, 10));
	const next = `${major}.${minor}.${patch + 1}`;
	// (the lock file names the version twice, at its top)
	for (const [file, times] of [
		['package.json', 1],
		['package-lock.json', 2]
	]) {
		let left = times;
		const text = readFileSync(`${dir}/${file}`, 'utf8').replace(
			new RegExp(`"version": "${was.replaceAll('.', '\\.')}"`, 'g'),
			(found) => (left-- > 0 ? `"version": "${next}"` : found)
		);
		writeFileSync(`${dir}/${file}`, text);
	}
	if (built) {
		// the build says its version itself
		sh(`grep -rlF '${was}' ${dir}/build ${dir}/build-agent | xargs sed -i 's/${was}/${next}/g'`);
		const { version, arch } = process;
		writeFileSync(`${dir}/.prebuilt`, `${next} ${version} ${arch}\n`);
	}
	return next;
}

/** An update to the next version of the same source, started as the agent starts it. */
async function updated(id, built = false) {
	await until(() => page('/').then((p) => p.username), 'the panel does not answer', 180_000);
	await shows('hosted.test', 'hosted', '/', 180_000);
	const runs = () =>
		JSON.parse(readFileSync('/opt/atc-server/current/package.json', 'utf8')).version;
	const was = runs();
	const next = nextRelease('/root/os-update', built);
	const kills = event('oom_kill');
	const reached = event('max');
	const were = restarts();
	const busy = visitor();
	let most = 0;
	const watch = setInterval(() => (most = Math.max(most, heldNow())), 100);
	const started = Date.now();
	let app;
	try {
		// the runner of the release that runs, in a unit of its own
		sh(`cp /opt/atc-server/current/install/update.sh /run/atc-server/update-${id}.sh`);
		await promisify(execFile)(
			'systemd-run',
			[
				...['--unit', `atc-update-${id}`, '--collect', '--property=KillMode=process'],
				...['--quiet', '--wait', '/bin/bash', `/run/atc-server/update-${id}.sh`],
				...['--id', id, '--from', '/root/os-update']
			],
			{ timeout: 45 * 60_000 }
		).catch(() => null);
	} finally {
		clearInterval(watch);
		app = await busy();
	}
	const minutes = ((Date.now() - started) / 60_000).toFixed(1);
	const state = JSON.parse(readFileSync(`/run/atc-server/update-${id}.json`, 'utf8'));
	const log = sh(`tail -n 12 /var/log/atc-server/update-${id}.log || true`);
	const note = `limit ${Math.round(Number(cgroup('memory.max')) / MB)} MB, at most ${Math.round(most / MB)} MB that cannot be taken back, the limit reached ${event('max') - reached} times; ${minutes} min; ${app.n} visits, p95 ${Math.round(app.p95)} ms`;
	await until(() => page('/').then((p) => p.username), 'the panel does not answer', 180_000);
	// whatever became of the update: nothing that runs was restarted, the application went on
	must(restarts() === were, `${were} → ${restarts()}; ${note}`);
	must(app.failed === 0, `the application did not answer ${app.failed} times; ${note}`);
	must(app.p95 < APP_P95_MS, `the application was held up; ${note}`);
	return { state, log, note, was, next, runs: runs(), killed: event('oom_kill') - kills };
}

// with no swap the build does not fit (about 700 MB beside what runs): the installer must say so
// before it begins, or the kernel end the build and nothing else; the release that runs must stay
export const tight = {
	'an update that does not fit in 1 GB harms nothing': async () => {
		const u = await updated('ostight');
		must(u.state.status === 'failed', `ended as ${u.state.status}; ${u.note}\n${u.log}`);
		must(u.runs === u.was, `${u.runs} runs, not ${u.was}`);
		must(
			/güncelleme başlatılmadı: \d+ MB bellek boş|derleme bellek yetmediği için sonlandırıldı/.test(
				u.log
			),
			`not said why:\n${u.log}`
		);
		return `${u.killed} of the build ended by the kernel; ${u.note}`;
	},
	// what servers get since releases come built: no room for a build is needed
	'an update to a release that came built, in 1 GB without swap': async () => {
		const u = await updated('osbuilt', true);
		must(u.state.status === 'done', `the update ended as ${u.state.status}; ${u.note}\n${u.log}`);
		must(u.runs === u.next, `${u.runs} runs, not ${u.next}`);
		must(u.killed === 0, `the kernel ended something; ${u.note}`);
		return u.note;
	}
};

// with the swap the installer adds on a server (a container cannot add its own: memory.sh gives it)
export const update = {
	'an update in 1 GB with swap for the build': async () => {
		const u = await updated('osmem');
		must(u.state.status === 'done', `the update ended as ${u.state.status}; ${u.note}\n${u.log}`);
		must(u.runs === u.next, `${u.runs} runs, not ${u.next}`);
		must(u.killed === 0, `the kernel ended something; ${u.note}`);
		return u.note;
	}
};
