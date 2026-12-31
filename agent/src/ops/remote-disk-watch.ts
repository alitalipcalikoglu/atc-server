// Remote disks that stopped are tried again, and units an older release wrote are brought up to date.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { log } from '../log.ts';
import { putUnitFiles } from '../os/units.ts';
import {
	cacheDir,
	confDir,
	mountPath,
	UNIT_DIR,
	unitName,
	upToDate
} from './remote-disk-config.ts';
import {
	enableUnit,
	prepareFolder,
	remoteDiskNames,
	retries,
	systemctl,
	UNIT_COPY,
	unitError
} from './remote-disk-units.ts';

const RETRY_FIRST_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;
/** Minutes until the next try after `tries` that did not help: 5, 10, 20, 40, then every hour. */
export const retryWait = (tries: number): number =>
	Math.min(RETRY_FIRST_MS * 2 ** tries, RETRY_MAX_MS);

/**
 * The server answered and refused, or what was asked for is not there: trying again changes
 * nothing, somebody has to. (Another host key, a wrong password or key, a share that is gone.)
 */
export const isLasting = (error: string | null): boolean =>
	error !== null &&
	/host key|knownhosts|known_hosts|REMOTE HOST IDENTIFICATION|unable to authenticate|permission denied|access denied|logon.?failure|mount error\((1|2|13)\)|InvalidAccessKeyId|SignatureDoesNotMatch|NoSuchBucket|\b(401|403)\b|unauthorized|invalid credentials/i.test(
		error
	);

/** `systemctl show -p Id -p ActiveState a b …`: a block of lines for each unit, by its name. */
export function parseActiveStates(out: string): Map<string, string> {
	const states = new Map<string, string>();
	for (const block of out.split(/\n\s*\n/)) {
		const id = /^Id=(.+)$/m.exec(block)?.[1];
		const state = /^ActiveState=(.+)$/m.exec(block)?.[1];
		if (id && state) states.set(id.trim(), state.trim());
	}
	return states;
}

/** Every minute: starts the disks whose time has come. */
export async function retryStoppedDisks(now = Date.now()): Promise<void> {
	const names = await remoteDiskNames();
	for (const known of retries.keys()) if (!names.includes(known)) retries.delete(known);
	if (names.length === 0) return;
	// one program for all of them: each disk had its own, every minute
	const states = parseActiveStates(
		(await systemctl(['show', '-p', 'Id', '-p', 'ActiveState', ...names.map(unitName)])).stdout
	);
	for (const name of names) {
		const state = states.get(unitName(name));
		if (state === 'active') retries.delete(name);
		if (state !== 'failed') continue;
		const known = retries.get(name);
		if (known?.at === null) continue;
		if (known && now < known.at) continue;
		const error = await unitError(name);
		if (isLasting(error)) {
			log.warn({ name, error }, 'remote disk refused, not tried again');
			retries.set(name, { tries: known?.tries ?? 0, at: null });
			continue;
		}
		if (known) {
			await systemctl(['reset-failed', unitName(name)]);
			await systemctl(['start', '--no-block', unitName(name)]);
		}
		const tries = known ? known.tries + 1 : 0;
		retries.set(name, { tries, at: now + retryWait(tries) });
	}
}

/**
 * What the agent's start writes for one disk, from its unit and the copy kept beside its secrets.
 * Taking the panel off with `--stop-hosting` deletes the units and keeps the records; a unit was
 * written only when a disk was saved, so after the panel was installed again no disk came back and
 * "connect again" had nothing to start. A disk saved before there was a copy
 * gets one from its unit.
 */
export function unitRepair(
	unit: string | null,
	copy: string | null
): { unit?: string; copy?: string; lost?: true } {
	if (unit === null) {
		if (copy === null) return { lost: true };
		return { unit: upToDate(copy) };
	}
	const text = upToDate(unit);
	return { ...(text !== unit ? { unit: text } : {}), ...(copy !== text ? { copy: text } : {}) };
}

/**
 * At the agent's start: units of earlier versions get the limit, a unit that is gone is written
 * again and started, and the minute look begins.
 */
export async function watchRemoteDisks(): Promise<void> {
	const units: Record<string, string> = {};
	const back: string[] = [];
	for (const name of await remoteDiskNames()) {
		const path = `${UNIT_DIR}/${unitName(name)}`;
		const kept = `${confDir(name)}/${UNIT_COPY}`;
		const unit = await readFile(path, 'utf8').catch(() => null);
		const fix = unitRepair(unit, await readFile(kept, 'utf8').catch(() => null));
		if (fix.lost) log.warn({ name }, 'remote disk without a unit: save it again in the panel');
		if (fix.copy !== undefined) await writeFile(kept, fix.copy, { mode: 0o600 });
		if (fix.unit === undefined) continue;
		units[path] = fix.unit;
		if (unit === null) back.push(name);
	}
	// (one that systemd does not read now is read at the next start; the look at the disks begins all
	// the same)
	await putUnitFiles(units).catch((err: unknown) =>
		log.error({ err }, 'systemd did not read the units of the remote disks')
	);
	for (const name of back) {
		await prepareFolder(mountPath(name));
		await mkdir(cacheDir(name), { recursive: true, mode: 0o700 });
		await enableUnit(name);
		await systemctl(['reset-failed', unitName(name)]);
		await systemctl(['start', '--no-block', unitName(name)]);
		log.info({ name }, 'remote disk unit written again');
	}
	let busy = false;
	setInterval(() => {
		// a disk that hangs may take longer than a minute: no second look beside the first
		if (busy) return;
		busy = true;
		void retryStoppedDisks()
			.catch((err: unknown) => log.warn({ err }, 'remote disks not looked at'))
			.finally(() => (busy = false));
	}, 60_000).unref();
}
