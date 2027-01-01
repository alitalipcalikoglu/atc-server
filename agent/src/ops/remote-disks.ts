// Remote disks under /mnt/<name>: SMB and NFS through the kernel, SFTP, S3 and WebDAV through rclone.
// Each disk is one systemd unit that mounts it, so systemd brings it back after a boot or a failure
// and nothing else waits for it. Secrets sit in root-only files next to it, never on a command line.
// The empty mount folder is immutable: while the disk is away nothing can be written to the local
// disk by mistake. Research: docs/research/remote-disks.md.
import { randomBytes } from 'node:crypto';
import { chmod, cp, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RemoteDisk, RemoteDiskStatus } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { SystemPackageId } from '../../../src/lib/shared/deps.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { cleanup, throwIfCancelled } from '../cancel.ts';
import { exec, type ExecOptions } from '../exec.ts';
import { log } from '../log.ts';
import { platform } from '../os/index.ts';
import type { Step } from '../os/types.ts';
import { activeState, daemonReload, putUnitFiles, showUnit } from '../os/units.ts';
import { notUndone } from '../undone.ts';
import { installRclone, RCLONE_BIN, rcloneVersion } from './rclone.ts';
import { defineOp, type OpContext } from './registry.ts';
import {
	cacheDir,
	confDir,
	endpointOf,
	failureLine,
	isKernel,
	locationOf,
	mountArgs,
	mountPath,
	NET_FLAGS,
	parseStatfs,
	rcloneConf,
	rclonePath,
	UNIT_DIR,
	unitFile,
	unitName
} from './remote-disk-config.ts';
import {
	enabledState,
	enableUnit,
	isMounted,
	prepareFolder,
	remoteDiskNames,
	retries,
	retryAt,
	systemctl,
	UNGUARDED_FOLDER,
	UNIT_COPY,
	unitError
} from './remote-disk-units.ts';

type Emit = OpContext['emit'];

/** Runs a command and turns its failure into the server's own words. */
async function attempt(cmd: string, args: readonly string[], opts: ExecOptions): Promise<string> {
	try {
		return (await exec(cmd, args, opts)).stdout;
	} catch (e) {
		const stderr = e instanceof AgentError && (e.detail as { stderr?: string })?.stderr;
		throw new AgentError('exec_failed', (stderr && failureLine(stderr)) || errMessage(e));
	}
}

/**
 * A package a feature needs: installed where it is missing. One that comes with install.sh counts
 * too: a server may have lost it, or was installed before the feature needed it.
 */
export async function ensurePackage(id: SystemPackageId, emit: Emit): Promise<void> {
	const { packages, packageNames } = platform();
	const names = packageNames[id];
	if (!names || (await packages.installed(names)).size > 0) return;
	const step: Step = async (cmd, args, opts) => void (await attempt(cmd, args, opts ?? {}));
	emit('log', { line: `installing ${names[0]}` });
	// a repository that does not answer must not stop a package another one has
	await packages.refresh(step).catch(() => undefined);
	await packages.install(names.slice(0, 1), step, { recommended: false });
}

const RPCBIND = ['rpcbind.socket', 'rpcbind.service'];
/**
 * The NFS client brings rpcbind, which listens on every address; a client does not need it. Closed
 * each time an NFS disk is applied and looked at afterwards. Audit 2026-12-23: it was closed once,
 * right after the package was installed, the answer was not read, and a close that failed then was
 * never tried again: the service stayed open to everyone and nothing said so. Gives back what to
 * tell the administrator when it still runs.
 */
export async function closeRpcbind(emit: Emit): Promise<string[]> {
	await exec('systemctl', ['disable', '--now', ...RPCBIND], { okCodes: [0, 1, 5] }).catch(
		() => undefined
	);
	const running: string[] = [];
	for (const unit of RPCBIND) {
		const state = await activeState(unit).catch(() => 'unknown');
		if (state === 'active' || state === 'activating' || state === 'unknown') running.push(unit);
	}
	if (!running.length) return [];
	const warning = `${running.join(' and ')} could not be stopped and may listen on every address of the server; a disk does not need it: systemctl disable --now ${RPCBIND.join(' ')}`;
	emit('log', { line: `!! ${warning}` });
	log.warn({ running }, 'rpcbind could not be stopped');
	return [warning];
}

/** What the kind of disk needs on the server; gives back what the administrator should hear. */
async function prepare(d: RemoteDisk, ctx: OpContext): Promise<string[]> {
	if (d.kind === 'smb') {
		await ensurePackage('cifs-utils', ctx.emit);
		return [];
	}
	if (d.kind === 'nfs') {
		await ensurePackage('nfs-common', ctx.emit);
		return closeRpcbind(ctx.emit);
	}
	await ensurePackage('fuse3', ctx.emit);
	if (!(await rcloneVersion())) await installRclone(ctx);
	return [];
}

/**
 * The keys the server has to show: the ones the administrator confirmed. A disk from before they
 * were asked for keeps the ones it learned on its first connection.
 */
function knownHosts(d: Extract<RemoteDisk, { kind: 'sftp' }>, previous: string | null): string {
	const label = d.port === 22 ? d.host : `[${d.host}]:${d.port}`;
	if (d.hostKeys) return d.hostKeys.map((key) => `${label} ${key}\n`).join('');
	if (previous?.split('\n').some((l) => l.startsWith(`${label} `))) return previous;
	throw new AgentError('forbidden', `${d.host}:${d.port}: its host key is not confirmed`);
}

async function writeSecrets(d: RemoteDisk, dir: string, previousHosts: string | null) {
	const put = (file: string, text: string) => writeFile(`${dir}/${file}`, text, { mode: 0o600 });
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await chmod(dir, 0o700);
	await put('disk.json', JSON.stringify({ ...endpointOf(d), location: locationOf(d) }));
	// the unit once more: the agent's start writes it again when it is gone (see `unitRepair`)
	await put(UNIT_COPY, unitFile(d));
	if (d.kind === 'smb')
		await put(
			'credentials',
			`username=${d.user}\npassword=${d.password}\n${d.domain ? `domain=${d.domain}\n` : ''}`
		);
	if (isKernel(d)) return;
	if (d.kind === 'sftp') {
		await put('known_hosts', knownHosts(d, previousHosts));
		if (d.privateKey) await put('key', `${d.privateKey.replace(/\r/g, '').trim()}\n`);
	}
	const password = d.kind === 's3' ? '' : d.password;
	const obscured = password
		? (await exec(RCLONE_BIN, ['obscure', '-'], { input: password })).stdout.trim()
		: '';
	await put('rclone.conf', rcloneConf(d, dir, obscured));
}

/** Connects once in a scratch folder: lists the folder and, unless read-only, writes a small file. */
async function trial(d: RemoteDisk, emit: Emit, previousHosts: string | null): Promise<void> {
	const dir = `/run/atc-server/disk-${randomBytes(6).toString('hex')}`;
	const probe = `.atc-check-${randomBytes(4).toString('hex')}`;
	await mkdir(dir, { recursive: true, mode: 0o700 });
	try {
		await writeSecrets(d, dir, previousHosts);
		emit('log', { line: 'connecting' });
		if (isKernel(d)) {
			const target = `${dir}/mnt`;
			await mkdir(target);
			await attempt('mount', mountArgs(d, dir, target), { timeoutMs: 60_000 });
			try {
				await attempt('ls', [target], { timeoutMs: 30_000 });
				if (!d.readOnly) {
					emit('log', { line: 'writing a test file' });
					await attempt('sh', ['-c', 'echo ok > "$1" && rm "$1"', 'sh', `${target}/${probe}`], {
						timeoutMs: 30_000
					});
				}
			} finally {
				await cleanup(() => exec('umount', ['-l', target], { okCodes: [0, 1, 32] }));
			}
			return;
		}
		const flags = [
			'--config',
			`${dir}/rclone.conf`,
			'--retries',
			'1',
			'--low-level-retries',
			'2',
			...NET_FLAGS
		];
		const base = rclonePath(d);
		const opts = { timeoutMs: 60_000 };
		await attempt(RCLONE_BIN, ['lsf', `disk:${base}`, '--max-depth', '1', ...flags], opts);
		if (d.readOnly) return;
		emit('log', { line: 'writing a test file' });
		const file = `disk:${base && !base.endsWith('/') ? `${base}/` : base}${probe}`;
		await attempt(RCLONE_BIN, ['rcat', file, ...flags], { ...opts, input: 'ok' });
		await attempt(RCLONE_BIN, ['deletefile', file, ...flags], opts);
	} finally {
		// only plain files of ours are left: never walk into a mount that did not come off
		if (!(await isMounted(`${dir}/mnt`))) await rm(dir, { recursive: true, force: true });
	}
}

/** Disks whose state is read at one time. */
const STATUS_AT_ONCE = 2;

async function restartAndWait(name: string): Promise<void> {
	retries.delete(name);
	await systemctl(['reset-failed', unitName(name)]);
	// --no-block and a poll of our own: the first failure is enough, systemd goes on trying
	await systemctl(['restart', '--no-block', unitName(name)]);
	const end = Date.now() + 70_000;
	while (Date.now() < end) {
		await sleep(500);
		throwIfCancelled();
		// one question without an answer (systemd starting itself anew) says nothing about the disk
		const now = await showUnit(unitName(name), 'ActiveState', 'SubState').catch(
			(): Record<string, string> => ({})
		);
		if (now.ActiveState === 'active' && (await isMounted(mountPath(name)))) return;
		if (now.ActiveState === 'failed' || now.SubState === 'auto-restart') break;
	}
	throw new AgentError(
		'exec_failed',
		(await unitError(name)) ?? 'the disk did not come up in time'
	);
}

async function teardown(name: string): Promise<void> {
	const path = mountPath(name);
	await systemctl(['disable', '--now', unitName(name)]);
	if (await isMounted(path)) await exec('umount', ['-l', path]);
	// a unit systemd still has enabled would be started at the next boot from a file that is gone
	// by then only if the removal below works: looked at before the file goes
	const still = await systemctl(['is-enabled', unitName(name)]);
	if (enabledState(still.stdout))
		throw new AgentError('exec_failed', `${unitName(name)} could not be switched off`);
	await rm(`${UNIT_DIR}/${unitName(name)}`, { force: true });
	await daemonReload();
	await systemctl(['reset-failed', unitName(name)]);
	if (await isMounted(path)) throw new AgentError('conflict', `${path}: still mounted`);
	await exec('chattr', ['-i', path], { okCodes: [0, 1] });
	// rmdir only removes an empty folder: data of the remote side can never be deleted here
	await rmdir(path).catch(() => undefined);
	await rm(confDir(name), { recursive: true, force: true });
	await rm(cacheDir(name), { recursive: true, force: true });
}

/** `host` as an address of a page has it: one of IPv6 in brackets, which is no name to look up. */
export function reachable(host: string, port: number): Promise<boolean> {
	return new Promise((done) => {
		const socket = connect({ host: host.replace(/^\[|\]$/g, ''), port });
		const end = (ok: boolean) => {
			socket.destroy();
			done(ok);
		};
		socket.setTimeout(4000, () => end(false));
		socket.once('connect', () => end(true));
		socket.once('error', () => end(false));
	});
}

type SavedServer = { host: string; port: number; location: string };
const savedServer = (name: string): Promise<SavedServer | null> =>
	readFile(`${confDir(name)}/disk.json`, 'utf8').then(
		(t) => JSON.parse(t) as SavedServer,
		() => null
	);

/**
 * Files in rclone's write cache that still wait for their upload. No cache at all is none; a cache
 * that cannot be read rejects: "unknown" must not pass for "nothing waits".
 */
export async function pendingUploads(
	name: string,
	meta = `${cacheDir(name)}/vfsMeta`
): Promise<number> {
	const r = await exec('grep', ['-rlE', '"Dirty": *true', '--include=*', meta], {
		okCodes: [0, 1, 2]
	});
	// no cache yet, or a record rclone removed between the listing and the read: no error of it
	const errors = r.stderr.split('\n').filter((l) => l && !/No such file or directory/.test(l));
	if (r.code === 2 && errors.length > 0)
		throw new Error(`the upload cache of ${name} cannot be read: ${errors[0]}`);
	return r.stdout.split('\n').filter(Boolean).length;
}

/** Throws while files of the disk wait for their upload, or while nobody can tell. */
export async function refuseWaitingUploads(
	name: string,
	count: (name: string) => Promise<number> = pendingUploads
): Promise<void> {
	const waiting = await count(name).catch((e: unknown) => {
		throw new AgentError(
			'conflict',
			`whether files still wait for their upload to the current server cannot be told, so nothing was changed: ${errMessage(e)}`
		);
	});
	if (waiting > 0)
		throw new AgentError(
			'conflict',
			`${waiting} files still wait for their upload to the current server`
		);
}

async function statusOf(name: string, countPending = true): Promise<RemoteDiskStatus> {
	const none = { totalBytes: null, usedBytes: null, availableBytes: null };
	// not known is not none: a backup counted as arrived while its files lay here
	const pending = countPending ? await pendingUploads(name).catch(() => null) : 0;
	const path = mountPath(name);
	if (!(await isMounted(path))) {
		let unanswered: string | null = null;
		const { ActiveState: is = '' } = await showUnit(unitName(name), 'ActiveState').catch(
			(e: unknown): Record<string, string> => {
				// told of this disk alone: the others are shown as they are
				unanswered = errMessage(e);
				return {};
			}
		);
		const trying = is === 'activating' || is === 'deactivating';
		return {
			name,
			state: trying ? 'connecting' : 'stopped',
			...none,
			pending,
			error: unanswered ?? (await unitError(name)),
			...(trying ? {} : { retryAt: retryAt(name) })
		};
	}
	const server = await savedServer(name);
	if (server && !(await reachable(server.host, server.port)))
		return { name, state: 'unreachable', ...none, pending, error: null };
	// in children with a hard limit: a dead server blocks these calls, and with them a thread here
	const limited = (args: string[]) =>
		exec('timeout', ['-k', '1', '8', ...args], { timeoutMs: 12_000 }).catch(() => null);
	// an answering server may still refuse (new host key, changed password): the folder must open
	if (!(await limited(['ls', '-U', path])))
		return { name, state: 'failing', ...none, pending, error: await unitError(name) };
	const stat = await limited(['stat', '-f', '-c', '%b %f %a %S', path]);
	return {
		name,
		state: 'connected',
		...(stat ? parseStatfs(stat.stdout) : none),
		pending,
		error: null
	};
}

defineOp('remotedisk.apply', async ({ disk, create }, ctx) => {
	const { name } = disk;
	const dir = confDir(name);
	const unit = `${UNIT_DIR}/${unitName(name)}`;
	const known = (await remoteDiskNames()).includes(name);
	if (create && known) throw new AgentError('conflict', `${name}: already exists`);
	if (create) {
		const there = await readdir(mountPath(name)).catch(() => []);
		if (there.length > 0 || (await isMounted(mountPath(name))))
			throw new AgentError('conflict', `${mountPath(name)}: the folder is in use`);
	}
	const moved = known && (await savedServer(name))?.location !== locationOf(disk);
	if (moved) await refuseWaitingUploads(name);
	const warnings = await prepare(disk, ctx);
	const hosts = await readFile(`${dir}/known_hosts`, 'utf8').catch(() => null);
	await trial(disk, ctx.emit, hosts);

	const backup = known ? `/run/atc-server/disk-old-${randomBytes(6).toString('hex')}` : null;
	const oldUnit = await readFile(unit, 'utf8').catch(() => null);
	let backupKept = false;
	if (backup) await cp(dir, backup, { recursive: true, mode: 0 });
	try {
		ctx.emit('log', { line: `mounting ${mountPath(name)}` });
		if (known) await systemctl(['stop', unitName(name)]);
		// counted again now that nothing can write any more: the disk was mounted and written to
		// while packages were installed and the new server was tried, and what came in then went
		// with the cache. Refused here, the settings of before come back below.
		if (moved) await refuseWaitingUploads(name);
		await rm(dir, { recursive: true, force: true });
		await writeSecrets(disk, dir, hosts);
		if (moved) await rm(cacheDir(name), { recursive: true, force: true });
		await mkdir(cacheDir(name), { recursive: true, mode: 0o700 });
		await putUnitFiles({ [unit]: unitFile(disk) });
		if (!(await prepareFolder(mountPath(name)))) warnings.push(UNGUARDED_FOLDER);
		await enableUnit(name);
		await restartAndWait(name);
	} catch (e) {
		const failed = await cleanup(async () => {
			if (!backup) return teardown(name);
			// a known disk always gets its settings back, also one whose unit file is missing: the
			// teardown it got then deleted its cache too, with the files that wait for their upload
			await systemctl(['stop', unitName(name)]);
			await rm(dir, { recursive: true, force: true });
			await cp(backup, dir, { recursive: true });
			await chmod(dir, 0o700);
			if (oldUnit === null) {
				await systemctl(['disable', unitName(name)]);
				await rm(unit, { force: true });
				await daemonReload();
			} else await putUnitFiles({ [unit]: oldUnit });
			await systemctl(['reset-failed', unitName(name)]);
			if (oldUnit === null) return;
			await systemctl(['restart', '--no-block', unitName(name)]);
			ctx.emit('log', { line: 'the previous settings are back in use' });
		}).then(
			() => null,
			(err: unknown) => ({ err })
		);
		if (failed === null) throw e;
		// The copy of the settings of before is the only one left: it stays where it is, named in
		// the error, instead of going with the `finally` below.
		const kept = backup;
		backupKept = kept !== null;
		throw notUndone(e, [
			{
				what: kept
					? `the settings of ${name} of before (a copy is in ${kept} until the server restarts)`
					: `what was written for ${name}`,
				err: failed.err
			}
		]);
	} finally {
		if (backup && !backupKept) await rm(backup, { recursive: true, force: true });
	}
	log.info({ name, kind: disk.kind }, 'remote disk mounted');
	return { ok: true as const, ...(warnings.length ? { warnings } : {}) };
});

defineOp('remotedisk.status', async ({ names, pending }) => ({
	// each one asks its server and starts programs of its own: a few at a time
	disks: await mapLimit(names, STATUS_AT_ONCE, (name) => statusOf(name, pending))
}));

defineOp('remotedisk.reconnect', async ({ name }) => {
	if (!(await remoteDiskNames()).includes(name))
		throw new AgentError('not_found', `${name}: no such disk`);
	// a mount that still holds files must not be taken down for a server that is not there
	const server = await savedServer(name);
	if (server && !(await reachable(server.host, server.port)))
		throw new AgentError('exec_failed', `${server.host}:${server.port} does not answer`);
	await restartAndWait(name);
	return { ok: true as const };
});

defineOp('remotedisk.remove', async ({ name }) => {
	await teardown(name);
	log.info({ name }, 'remote disk removed');
	return { ok: true as const };
});
