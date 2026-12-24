// Log files the panel keeps in check: pm2 logs of hosted apps under /srv/apps/*/logs, container json
// logs and the systemd journal. Sizes, limits (rotation / truncation / journald drop-in) and clearing.
import { within } from '../disk-alive.ts';
import { APPS_DIR } from '../../../src/lib/shared/paths.ts';
import {
	copyFile,
	mkdir,
	readdir,
	rename,
	rm,
	stat,
	lstat,
	truncate,
	writeFile,
	chown
} from 'node:fs/promises';
import { join } from 'node:path';
import { defineOp } from './registry.ts';
import { logsHeld } from '../app-dir.ts';
import { diskSize, emptyJsonLog } from '../json-log.ts';
import { exec } from '../exec.ts';
import { forgetStarts } from '../os/units.ts';
import { containerLogFiles, inspectLogPath } from './docker.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

const JOURNALD_DROPIN = '/etc/systemd/journald.conf.d/atc-server.conf';
const SYSTEMCTL_ENV = { SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };
const LOG_FILE = /\.log(\.\d+)?$/;
/** How long the look at one app's log folder may take. */
const LOGS_HELD_MS = 10_000;

/**
 * Every log file of every hosted app: <dir>/logs/*.log and its rotated copies. They are emptied and
 * moved as root, so only plain files in a folder the app itself cannot change count. `skipped` names
 * the apps left out for that: their logs are neither limited nor cleared. Audit 2026-12-23: they
 * were left out without a word, "Temizle" said it was done and the logs grew until the disk was full.
 */
export async function appLogFiles(
	root = APPS_DIR
): Promise<{ files: string[]; skipped: string[] }> {
	const files: string[] = [];
	const skipped: string[] = [];
	const apps = await readdir(root, { withFileTypes: true }).catch(() => []);
	for (const a of apps) {
		if (!a.isDirectory()) continue;
		const dir = join(root, a.name, 'logs');
		// a log folder on a disk that does not answer: this app is left out, the others are not
		const held = await within(
			LOGS_HELD_MS,
			logsHeld(join(root, a.name)),
			() => new Error('late')
		).catch(() => null);
		if (held === null) {
			skipped.push(a.name);
			continue;
		}
		if (!held) {
			// no logs folder: nothing to leave out
			if (await lstat(dir).catch(() => null)) skipped.push(a.name);
			continue;
		}
		for (const f of await readdir(dir).catch(() => [])) {
			if (!LOG_FILE.test(f)) continue;
			const s = await lstat(join(dir, f)).catch(() => null);
			if (s?.isFile() && s.nlink === 1) files.push(join(dir, f));
		}
	}
	return { files, skipped: skipped.sort() };
}
/** `skipped` only when there is something to say. */
const named = (skipped: string[]) => (skipped.length ? { skipped } : {});

async function sizeOf(path: string): Promise<number> {
	return stat(path).then(
		(s) => s.size,
		() => 0
	);
}
async function totalSize(paths: string[]): Promise<number> {
	let n = 0;
	for (const p of paths) n += await sizeOf(p);
	return n;
}

/** `56.0M` / `1.2G` / `512B` -> bytes. */
export function parseSize(text: string): number {
	const m = /([\d.]+)\s*([KMGT]?)B?\b/i.exec(text);
	if (!m) return 0;
	const units: Record<string, number> = {
		'': 1,
		K: 1024,
		M: 1024 ** 2,
		G: 1024 ** 3,
		T: 1024 ** 4
	};
	const unit = units[(m[2] ?? '').toUpperCase()] ?? 1;
	return Math.round(Number(m[1]) * unit);
}

async function journalUsage(): Promise<number> {
	const r = await exec('journalctl', ['--disk-usage'], {
		env: SYSTEMCTL_ENV,
		timeoutMs: 15_000
	}).catch(() => null);
	return r ? parseSize(r.stdout) : 0;
}

defineOp('logs.usage', async ({ parts }) => {
	const want = (p: 'apps' | 'docker' | 'journal') => !parts || parts.includes(p);
	const apps = want('apps') ? await appLogFiles() : { files: [], skipped: [] };
	const [appsBytes, dockerBytes, journalBytes] = await Promise.all([
		totalSize(apps.files),
		want('docker')
			? containerLogFiles().then((l) =>
					Promise.all(l.map((c) => diskSize(c.path))).then((x) => x.reduce((a, b) => a + b, 0))
				)
			: 0,
		want('journal') ? journalUsage() : 0
	]);
	return { appsBytes, dockerBytes, journalBytes, ...named(apps.skipped) };
});

defineOp('logs.configure', async ({ journalDays, journalMaxMb }) => {
	await mkdir('/etc/systemd/journald.conf.d', { recursive: true });
	await writeFile(
		JOURNALD_DROPIN,
		`# written by ATC Server (Settings › Maintenance); edits are overwritten\n[Journal]\nSystemMaxUse=${journalMaxMb}M\nMaxRetentionSec=${journalDays}day\n`,
		{ mode: 0o644 }
	);
	await forgetStarts('systemd-journald');
	await exec('systemctl', ['restart', 'systemd-journald'], {
		env: SYSTEMCTL_ENV,
		timeoutMs: 30_000
	});
	await exec('journalctl', [`--vacuum-time=${journalDays}d`, `--vacuum-size=${journalMaxMb}M`], {
		env: SYSTEMCTL_ENV,
		timeoutMs: 60_000,
		okCodes: [0, 1]
	});
	return { ok: true as const };
});

/** copy + truncate rotation of one file: f -> f.1 -> f.2 ... up to `keep` copies. */
async function rotate(path: string, keep: number): Promise<void> {
	const s = await stat(path);
	await rm(`${path}.${keep}`, { force: true });
	for (let i = keep - 1; i >= 1; i--) {
		await rename(`${path}.${i}`, `${path}.${i + 1}`).catch(() => undefined);
	}
	await copyFile(path, `${path}.1`);
	await chown(`${path}.1`, s.uid, s.gid).catch(() => undefined);
	await truncate(path, 0);
}

defineOp('logs.trimApps', async ({ maxBytes, keep }) => {
	let rotated = 0;
	const { files, skipped } = await appLogFiles();
	for (const f of files) {
		if (!f.endsWith('.log')) continue;
		if ((await sizeOf(f)) <= maxBytes) continue;
		await rotate(f, keep);
		rotated++;
	}
	return { rotated, ...named(skipped) };
});

defineOp('logs.trimDocker', async ({ maxBytes }) => {
	let truncated = 0;
	for (const c of await containerLogFiles()) {
		if ((await diskSize(c.path)) <= maxBytes) continue;
		await emptyJsonLog(c.path);
		truncated++;
	}
	return { truncated };
});

defineOp('logs.clear', async ({ target, id }) => {
	if (target === 'journal') {
		const before = await journalUsage();
		await exec('journalctl', ['--rotate'], {
			env: SYSTEMCTL_ENV,
			timeoutMs: 30_000,
			okCodes: [0, 1]
		});
		await exec('journalctl', ['--vacuum-time=1s'], {
			env: SYSTEMCTL_ENV,
			timeoutMs: 60_000,
			okCodes: [0, 1]
		});
		const after = await journalUsage();
		return { ok: true as const, freedBytes: Math.max(0, before - after) };
	}
	if (target === 'docker') {
		if (!id) throw new AgentError('bad_request', 'container id missing');
		const path = await inspectLogPath(id);
		if (!path) throw new AgentError('not_found', `container ${id} has no log file`);
		return { ok: true as const, freedBytes: await emptyJsonLog(path) };
	}
	let freedBytes = 0;
	const { files, skipped } = await appLogFiles();
	for (const f of files) {
		freedBytes += await sizeOf(f);
		if (f.endsWith('.log')) await truncate(f, 0);
		else await rm(f, { force: true });
	}
	return { ok: true as const, freedBytes, ...named(skipped) };
});
