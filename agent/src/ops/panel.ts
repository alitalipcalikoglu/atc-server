// The panel's own configuration lives in /etc/atc-server/panel.env, owned by root. Changing the
// domain or TLS mode from the UI therefore goes through the agent: rewrite the three keys in place
// (atomic temp + rename, other keys and comments untouched) and restart the panel a moment later.
import { replaceSystemFile, writeDurable } from '../os/system-file.ts';
import {
	readFile,
	writeFile,
	stat,
	chmod,
	copyFile,
	mkdir,
	readdir,
	realpath
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { forgetStarts } from '../os/units.ts';
import { log } from '../log.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { platform } from '../os/index.ts';
import { UPDATE_CUT, UPDATE_STOPPED } from '../../../src/lib/shared/update-errors.ts';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';

export const PANEL_ENV_FILE = process.env.PANEL_ENV_FILE ?? '/etc/atc-server/panel.env';
export const PANEL_UNIT = 'atc-panel.service';

export function parseEnvFile(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
		if (m) out[m[1]!] = m[2]!;
	}
	return out;
}

/** Replaces the values of `keys` where they occur, appends the ones that are missing. */
export function patchEnvText(text: string, keys: Record<string, string>): string {
	// one value, one line: a line end in it would add keys of its own (before: `fallbackHost`)
	for (const [k, v] of Object.entries(keys))
		if (/[\r\n\0]/.test(v)) throw new AgentError('bad_request', `${k}: not a single line`);
	const pending = new Map(Object.entries(keys));
	const lines = text.replace(/\n$/, '').split('\n');
	const out = lines.map((line) => {
		const m = /^([A-Z_][A-Z0-9_]*)=/.exec(line);
		if (m && pending.has(m[1]!)) {
			const v = pending.get(m[1]!)!;
			pending.delete(m[1]!);
			return `${m[1]}=${v}`;
		}
		return line;
	});
	for (const [k, v] of pending) out.push(`${k}=${v}`);
	return out.join('\n') + '\n';
}

export function primaryIp(): string {
	for (const list of Object.values(networkInterfaces())) {
		for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
	}
	return '127.0.0.1';
}

/**
 * Where the panel is opened. Without a domain that is the server's address; over HTTPS there too
 * when asked (Caddy serves it with a certificate of its own authority, which a browser has to be
 * told to trust).
 */
export function originFor(domain: string | null, tls: boolean, fallbackHost: string): string {
	return `${tls ? 'https' : 'http'}://${domain || fallbackHost}`;
}

defineOp('panel.config.set', async ({ domain, tls, fallbackHost }) => {
	const text = await readFile(PANEL_ENV_FILE, 'utf8').catch(() => {
		throw new AgentError('not_found', `${PANEL_ENV_FILE} missing`);
	});
	const origin = originFor(domain, tls, fallbackHost ?? primaryIp());
	const next = patchEnvText(text, {
		ORIGIN: origin,
		DOMAIN: domain ?? '',
		SESSION_SECURE: String(tls)
	});
	// the file holds the key every stored secret is encrypted with: whole on the disk, or as before
	await replaceSystemFile(PANEL_ENV_FILE, next);
	log.info({ origin }, 'panel origin changed');
	return { ok: true as const, origin };
});

defineOp('panel.restart', async ({ delayMs }) => {
	setTimeout(() => {
		forgetStarts(PANEL_UNIT)
			.then(() => exec('systemctl', ['restart', PANEL_UNIT], { timeoutMs: 60_000 }))
			.catch((e: unknown) => log.error({ err: e }, 'panel restart failed'));
	}, delayMs).unref();
	return Promise.resolve({ ok: true as const });
});

// ---- self-update ---------------------------------------------------------------------------------
export const APP_DIR = '/opt/atc-server';
export const UPDATE_RUN_DIR = '/run/atc-server';
export const UPDATE_LOG_DIR = '/var/log/atc-server';

type UpdateSource = OpParams<'panel.update.start'>['source'];
/** update.sh's arguments for a source; the token goes in a root-only file, never on argv. */
export function updateArgs(id: string, source: UpdateSource, tokenFile?: string): string[] {
	const args = ['--id', id];
	if (source.kind === 'release') {
		args.push('--switch', source.path);
	} else {
		args.push('--url', source.url, '--sha256', source.sha256, '--sig-url', source.signatureUrl);
		if (source.chain) {
			args.push('--repo', source.chain.repo, '--version', source.chain.version);
			if (source.chain.includePrerelease) args.push('--prerelease');
		}
		if (tokenFile) args.push('--token-file', tokenFile);
	}
	return args;
}

/** The lock of installations, updates and restores (install.sh, install/update.sh, restore.mjs). */
export const ADMIN_LOCK = '/run/lock/atc-server-admin.lock';
export const RECOVER_UNIT = 'atc-update-recover.service';
export const UPDATE_RECORD = '/var/lib/atc-server/.update/state';

export type UpdateDeps = {
	/** Whether one of them holds the lock now. */
	locked: () => Promise<boolean>;
	/** Whether the unit of this update still runs. */
	unitRuns: (id: string) => Promise<boolean>;
	/** Starts the recovery of a switch that was cut off. */
	recover: () => Promise<void>;
	runDir: string;
	logDir: string;
	record: string;
};
/** A runner that is being stopped still writes its last word: its unit is `deactivating` then. */
export const stillRuns = (state: string): boolean =>
	['active', 'activating', 'deactivating'].includes(state.trim());
/** `flock -n -E 75` ends with 75 when somebody holds it; the file is made when it is not there. */
export const lockHeld = async (path: string): Promise<boolean> =>
	(await exec('flock', ['-n', '-E', '75', path, 'true'], { timeoutMs: 10_000, okCodes: [0, 75] }))
		.code === 75;
export const updateDeps: UpdateDeps = {
	locked: () => lockHeld(ADMIN_LOCK),
	unitRuns: async (id) =>
		stillRuns(
			(
				await exec('systemctl', ['is-active', `atc-update-${id}.service`], {
					timeoutMs: 10_000,
					okCodes: [0, 1, 2, 3, 4]
				})
			).stdout
		),
	recover: async () => {
		await exec('systemctl', ['reset-failed', RECOVER_UNIT], { timeoutMs: 10_000 }).catch(
			() => undefined
		);
		await exec('systemctl', ['start', '--no-block', RECOVER_UNIT], { timeoutMs: 30_000 });
	},
	runDir: UPDATE_RUN_DIR,
	logDir: UPDATE_LOG_DIR,
	record: UPDATE_RECORD
};

type UpdateState = {
	status: string;
	phase: string;
	previous?: string;
	release?: string;
	error: string | null;
	at: string;
};
const readState = (file: string): Promise<UpdateState | null> =>
	readFile(file, 'utf8').then(
		(t) => JSON.parse(t) as UpdateState,
		() => null
	);

/**
 * The state of an update as its runner last wrote it. A runner that was killed (out of memory, a
 * stop by hand) wrote nothing after "running": the page went on asking and the update button stayed
 * off until the server was restarted. While the state says running the unit is
 * asked; when it is gone the update has failed, and a switch it left half done is set right by the
 * recovery that otherwise waits for the next boot.
 */
export async function updateState(
	id: string,
	d: UpdateDeps = updateDeps
): Promise<UpdateState | null> {
	const file = `${d.runDir}/update-${id}.json`;
	const state = await readState(file);
	if (state?.status !== 'running' || (await d.unitRuns(id))) return state;
	// the runner may have written its last word and ended between the two questions
	const again = await readState(file);
	if (again?.status !== 'running') return again;
	const cut = await stat(d.record).then(
		() => true,
		() => false
	);
	const ended: UpdateState = {
		...again,
		status: 'failed',
		error: cut ? UPDATE_CUT : UPDATE_STOPPED,
		at: new Date().toISOString()
	};
	await writeDurable(file, JSON.stringify(ended), { mode: 0o600 });
	log.error({ id, phase: again.phase, cut }, 'the update runner is gone without a last word');
	if (cut) await d.recover().catch((e: unknown) => log.error({ err: e }, 'recovery not started'));
	return ended;
}

const BUSY = 'an installation, update or restore is running';
/**
 * Starts one update at a time. The runner takes the lock a moment after it was started: a second
 * request in between passed the look at it, failed there later, and the panel followed that one.
 * So the starts wait for each other, and the runner started last counts until it has ended.
 */
export function oneUpdate(d: Pick<UpdateDeps, 'locked' | 'unitRuns'>) {
	let last: string | null = null;
	let tail: Promise<unknown> = Promise.resolve();
	return (start: () => Promise<string>): Promise<string> => {
		const turn = tail.then(async () => {
			if ((last !== null && (await d.unitRuns(last))) || (await d.locked()))
				throw new AgentError('busy', BUSY);
			return (last = await start());
		});
		tail = turn.catch(() => undefined);
		return turn;
	};
}
const updateTurn = oneUpdate(updateDeps);

defineOp('panel.update.start', async ({ source }) => ({
	ok: true as const,
	id: await updateTurn(() => startUpdate(source))
}));

async function startUpdate(source: OpParams<'panel.update.start'>['source']): Promise<string> {
	// the update installs packages and restarts the agent; apt has one lock
	if (await platform().packages.upgrading())
		throw new AgentError('conflict', 'a package upgrade is running; the update waits for its end');
	if (source.kind === 'release') {
		// a release whose package.json cannot be read is not one to go back to
		const text = await readFile(`${source.path}/package.json`, 'utf8').catch(() => null);
		if (text === null || versionIn(text) === null)
			throw new AgentError('bad_request', `${source.path}: this release cannot be read`);
	}
	const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	await mkdir(UPDATE_RUN_DIR, { recursive: true });
	// Copy the runner out of the release tree: bash reads scripts incrementally and the tree is swapped.
	const script = `${UPDATE_RUN_DIR}/update-${id}.sh`;
	const current = await realpath(`${APP_DIR}/current`).catch(() => null);
	// the running release's own runner: a release is checked by it before anything of it is run
	if (!current) throw new AgentError('not_found', 'install/update.sh not found');
	await copyFile(`${current}/install/update.sh`, script);
	await chmod(script, 0o700);
	let tokenFile: string | undefined;
	if (source.kind === 'url' && source.token) {
		tokenFile = `${UPDATE_RUN_DIR}/update-${id}.token`;
		await writeFile(tokenFile, `Authorization: Bearer ${source.token}\n`, { mode: 0o600 });
	}
	const args = updateArgs(id, source, tokenFile);
	await writeFile(
		`${UPDATE_RUN_DIR}/update-${id}.json`,
		JSON.stringify({
			id,
			status: 'running',
			phase: 'queued',
			previous: current,
			release: null,
			error: null,
			at: new Date().toISOString()
		})
	);
	await exec(
		'systemd-run',
		[
			'--unit',
			`atc-update-${id}`,
			'--collect',
			'--property=KillMode=process',
			'--quiet',
			'/bin/bash',
			script,
			...args
		],
		{ timeoutMs: 30_000 }
	);
	log.warn({ id, source: source.kind }, 'self-update started');
	return id;
}

/** The last lines of an update's log. The installer colours its headings for a terminal. */
export const updateLogLines = (text: string): string[] =>
	stripVTControlCharacters(text).split('\n').filter(Boolean).slice(-80);

const UPDATE_STATUSES = ['running', 'done', 'failed', 'rolled_back'] as const;
defineOp('panel.update.status', async ({ id }) => {
	const j = await updateState(id);
	// a state that is lost or unreadable says nothing: the runner itself does
	const lost = j === null || !UPDATE_STATUSES.some((s) => s === j.status);
	const runs = lost && (await updateDeps.unitRuns(id));
	const logText = await readFile(`${UPDATE_LOG_DIR}/update-${id}.log`, 'utf8').catch(() => '');
	const lines = updateLogLines(logText);
	if (!j)
		return {
			id,
			status: runs ? ('running' as const) : ('unknown' as const),
			phase: '',
			previous: null,
			release: null,
			error: null,
			at: null,
			log: lines
		};
	const status =
		UPDATE_STATUSES.find((s) => s === j.status) ?? (runs ? ('running' as const) : 'unknown');
	return {
		id,
		status,
		phase: j.phase,
		previous: j.previous || null,
		release: j.release || null,
		error: j.error,
		at: j.at,
		log: lines
	};
});

/**
 * The release the running pm2 daemon was started from (install/pm2-root.service writes it). The
 * daemon loads its files again for every app it starts, so that directory has to stay until pm2
 * restarts from another one; install/prune-releases.sh keeps it for the same reason.
 */
export async function pm2Release(appDir = APP_DIR): Promise<string | null> {
	const recorded = (await readFile(`${appDir}/pm2-release`, 'utf8').catch(() => '')).trim();
	return recorded ? realpath(recorded).catch(() => null) : null;
}

/** Why a release directory cannot be deleted, or null. */
export async function releaseInUse(path: string, appDir = APP_DIR): Promise<string | null> {
	const real = await realpath(path).catch(() => null);
	if (!real) return null;
	if (real === (await realpath(`${appDir}/current`).catch(() => null)))
		return 'the active release cannot be removed';
	if (real === (await pm2Release(appDir)))
		return 'pm2 runs from this release; it can be removed after pm2 restarts from another one';
	return null;
}

defineOp('panel.release.remove', async ({ path }) => {
	const root = `${APP_DIR}/releases/`;
	const name = path.startsWith(root) ? path.slice(root.length) : '';
	if (!name || name.includes('/') || name.startsWith('.'))
		throw new AgentError('bad_request', 'not a release path');
	const used = await releaseInUse(path);
	if (used) throw new AgentError('conflict', used);
	// under the lock of installations and updates: an update that runs may still go back to this
	// very folder, and removing it took its way back away
	const r = await exec('flock', ['-n', '-E', '75', ADMIN_LOCK, 'rm', '-rf', '--', path], {
		timeoutMs: 120_000,
		okCodes: [0, 75]
	});
	if (r.code === 75)
		throw new AgentError(
			'conflict',
			'an installation or update is running; releases can be removed when it has ended',
			{ reason: 'installing' }
		);
	return { ok: true as const };
});

/** The version a package.json names: '' when it names none, null when it cannot be read. */
export function versionIn(text: string): string | null {
	try {
		const version = (JSON.parse(text) as { version?: unknown } | null)?.version;
		return typeof version === 'string' ? version : '';
	} catch {
		return null;
	}
}

defineOp('panel.releases', async () => {
	const current = await realpath(`${APP_DIR}/current`).catch(() => null);
	const names = await readdir(`${APP_DIR}/releases`).catch(() => [] as string[]);
	const releases = [];
	for (const n of names) {
		if (n.startsWith('.')) continue;
		const path = `${APP_DIR}/releases/${n}`;
		const text = await readFile(`${path}/package.json`, 'utf8').catch(() => null);
		// not a release: no package.json at all
		if (text === null) continue;
		const st = await stat(path).catch(() => null);
		if (!st) continue;
		const pm2Version = await readFile(`${path}/node_modules/pm2/package.json`, 'utf8').then(
			(t) => versionIn(t),
			() => null
		);
		const pm2Guarded = existsSync(`${path}/install/pm2-no-channel.cjs`);
		const base = { path, installedAt: st.mtime.toISOString(), pm2Version, pm2Guarded };
		// a file cut short by a full disk or a power cut made the whole list fail, and with it the
		// page that could have removed the folder: listed, by its folder's name
		const version = versionIn(text);
		releases.push(
			version === null
				? { ...base, version: n, unreadable: true }
				: { ...base, version: version || 'unknown' }
		);
	}
	releases.sort((a, b) => (a.installedAt < b.installedAt ? 1 : -1));
	return { current, pm2: await pm2Release(), releases };
});
