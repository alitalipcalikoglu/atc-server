// Log files the panel keeps in check: pm2 logs of hosted apps under /srv/apps/*/logs, container json
// logs and the systemd journal. Sizes, limits (rotation / truncation / journald drop-in) and clearing.
import { within } from '../disk-alive.ts';
import { APPS_DIR } from '../../../src/lib/shared/paths.ts';
import {
	mkdir,
	open,
	readdir,
	rename,
	rm,
	stat,
	lstat,
	truncate,
	writeFile,
	chown
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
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

/** Bytes of the journal; null when journalctl did not say: unknown is not "0 B" (audit 2026-12-23). */
async function journalUsage(): Promise<number | null> {
	const r = await exec('journalctl', ['--disk-usage'], {
		env: SYSTEMCTL_ENV,
		timeoutMs: 15_000
	}).catch(() => null);
	return r && /[\d.]+\s*[KMGT]?i?B?/i.test(r.stdout) ? parseSize(r.stdout) : null;
}
/** What a clean-up freed; null when one of the two sizes is not known. */
export const freed = (before: number | null, after: number | null): number | null =>
	before === null || after === null ? null : Math.max(0, before - after);

defineOp('logs.usage', async ({ parts }) => {
	const want = (p: 'apps' | 'docker' | 'journal') => !parts || parts.includes(p);
	const apps = want('apps') ? await appLogFiles() : { files: [], skipped: [] };
	const own = want('apps') ? await ownLogs() : [];
	const [appsBytes, dockerBytes, journalBytes] = await Promise.all([
		totalSize([...apps.files, ...own]),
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
	// only 0: a clean-up that failed was passed over and the settings answered "saved"
	await exec('journalctl', [`--vacuum-time=${journalDays}d`, `--vacuum-size=${journalMaxMb}M`], {
		env: SYSTEMCTL_ENV,
		timeoutMs: 60_000
	});
	return { ok: true as const };
});

/**
 * pm2's own log: a line for every start, exit and error of every app. pm2 never rotates it; it is
 * limited with the logs of the apps and emptied in place, so the agent's reader goes on reading.
 */
const pm2Log = (): string => process.env.ATC_PM2_LOG ?? '/root/.pm2/pm2.log';
async function ownLogs(): Promise<string[]> {
	const s = await lstat(pm2Log()).catch(() => null);
	return s?.isFile() && s.nlink === 1 ? [pm2Log()] : [];
}

/** Removes the copies of a log numbered above `keep`: a lowered setting frees the room at once. */
export async function pruneCopies(path: string, keep: number): Promise<number> {
	const name = basename(path);
	let gone = 0;
	for (const f of await readdir(dirname(path)).catch(() => [] as string[])) {
		if (!f.startsWith(`${name}.`)) continue;
		const n = f.slice(name.length + 1);
		if (!/^\d+$/.test(n) || Number(n) <= keep) continue;
		await rm(join(dirname(path), f), { force: true });
		gone++;
	}
	return gone;
}

/** Copies the last `bytes` of a file to `to`; the reads are small, the file may be huge. */
async function copyEnd(from: string, to: string, bytes: number, size: number): Promise<void> {
	const source = await open(from, 'r');
	try {
		const target = await open(to, 'w', 0o640);
		try {
			const chunk = Buffer.allocUnsafe(1024 * 1024);
			let at = Math.max(0, size - bytes);
			while (at < size) {
				const { bytesRead } = await source.read(chunk, 0, Math.min(chunk.length, size - at), at);
				if (bytesRead === 0) break;
				let done = 0;
				while (done < bytesRead)
					done += (await target.write(chunk, done, bytesRead - done)).bytesWritten;
				at += bytesRead;
			}
		} finally {
			await target.close();
		}
	} finally {
		await source.close();
	}
}

/**
 * Rotation of one file by copy and truncate (the writer keeps its handle): f -> f.1 -> f.2 … up
 * to `keep` copies. The copy holds at most the last `maxBytes`, so the copies together are bounded
 * too, and a disk without room for the copy still gets the file emptied: that is the moment the
 * limit exists for (audit 2026-12-23: the whole file was copied first, and a full disk kept it).
 */
export async function rotate(
	path: string,
	keep: number,
	maxBytes: number
): Promise<'copied' | 'emptied'> {
	const s = await stat(path);
	await pruneCopies(path, keep - 1);
	for (let i = keep - 1; i >= 1; i--) {
		await rename(`${path}.${i}`, `${path}.${i + 1}`).catch(() => undefined);
	}
	let how: 'copied' | 'emptied' = 'copied';
	try {
		await copyEnd(path, `${path}.1`, maxBytes, s.size);
		await chown(`${path}.1`, s.uid, s.gid).catch(() => undefined);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code !== 'ENOSPC' && code !== 'EDQUOT') throw err;
		await rm(`${path}.1`, { force: true });
		how = 'emptied';
	}
	await truncate(path, 0);
	return how;
}

defineOp('logs.trimApps', async ({ maxBytes, keep }) => {
	let rotated = 0;
	let emptied = 0;
	const failed: string[] = [];
	const { files, skipped } = await appLogFiles();
	for (const f of [...files, ...(await ownLogs())]) {
		if (!f.endsWith('.log')) continue;
		// one file's trouble is its own: the logs of the other apps are still limited
		try {
			await pruneCopies(f, keep);
			if ((await sizeOf(f)) <= maxBytes) continue;
			if ((await rotate(f, keep, maxBytes)) === 'emptied') emptied++;
			rotated++;
		} catch (err) {
			failed.push(`${f}: ${(err as Error).message}`.slice(0, 500));
		}
	}
	return {
		rotated,
		...(emptied ? { emptied } : {}),
		...(failed.length ? { failed: failed.slice(0, 100) } : {}),
		...named(skipped)
	};
});

defineOp('logs.trimDocker', async ({ maxBytes }) => {
	let truncated = 0;
	const failed: string[] = [];
	for (const c of await containerLogFiles()) {
		try {
			if ((await diskSize(c.path)) <= maxBytes) continue;
			await emptyJsonLog(c.path);
			truncated++;
		} catch (err) {
			failed.push(`${c.path}: ${(err as Error).message}`.slice(0, 500));
		}
	}
	return { truncated, ...(failed.length ? { failed: failed.slice(0, 100) } : {}) };
});

defineOp('logs.clear', async ({ target, id }) => {
	if (target === 'journal') {
		const before = await journalUsage();
		// only 0, with what journalctl said: a clean-up that failed answered "cleared, 0 B freed"
		// (audit 2026-12-23)
		await exec('journalctl', ['--rotate'], { env: SYSTEMCTL_ENV, timeoutMs: 30_000 });
		await exec('journalctl', ['--vacuum-time=1s'], { env: SYSTEMCTL_ENV, timeoutMs: 60_000 });
		return { ok: true as const, freedBytes: freed(before, await journalUsage()) };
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
