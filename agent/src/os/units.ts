// The units of systemd the agent writes, and starts of services that an administrator ordered.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { exec } from '../exec.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { writeDurable } from './system-file.ts';

/**
 * There while systemd has not read what was written to its units. Under /run: a server that starts
 * reads them all.
 */
const UNREAD = '/run/atc-server/units-unread';

export const daemonReload = (): Promise<unknown> =>
	exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });

/** `Key=value` lines, as `systemctl show` and `timedatectl show` print them. */
export function parseShow(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const i = line.indexOf('=');
		if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	return out;
}
/** The same for several units: an empty line stands between them. */
export const parseShows = (text: string): Record<string, string>[] =>
	text
		.split(/\n\s*\n/)
		.map(parseShow)
		.filter((p) => Object.keys(p).length > 0);

/** For a systemd command that is not run by `exec`, whose environment has this already. */
export const SYSTEMCTL_ENV = { SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };

/** The full name of a unit: one without a suffix is a service. */
export const unitSuffix = (n: string): string => (n.includes('.') ? n : `${n}.service`);

/**
 * What systemd says of units, asked in one go: the properties of each, by name. A systemd that does
 * not answer is an error, never "none of them".
 */
export const showUnits = async (
	units: readonly string[],
	properties: readonly string[]
): Promise<Record<string, string>[]> =>
	units.length === 0
		? []
		: parseShows(
				(
					await exec('systemctl', ['show', '-p', properties.join(','), '--', ...units], {
						timeoutMs: 20_000
					})
				).stdout
			);
export const showUnit = async (
	unit: string,
	...properties: string[]
): Promise<Record<string, string>> => (await showUnits([unit], properties))[0] ?? {};

const isActiveCall = (unit: string) =>
	// 3: it does not run, 4: systemd knows no such unit; 1 is a systemd that could not be asked
	exec('systemctl', ['is-active', unit], { timeoutMs: 15_000, okCodes: [0, 3, 4] });
/** Whether a unit runs; one that reads its settings again at this moment does too. */
export const isActive = async (unit: string): Promise<boolean> =>
	(await isActiveCall(unit)).code === 0;
/** The word for how it stands: `activating`, `failed`… */
export const activeState = async (unit: string): Promise<string> =>
	(await isActiveCall(unit)).stdout.trim();

/**
 * Writes the unit files whose text differs, whole or not at all, and has systemd read them. True
 * when something was written or read. A reading that failed, or that a stop of the agent cut off, is
 * owed: the files say the same at the next start, and only the mark tells that systemd does not know
 * them (before: the memory limit of the panel stayed without effect until something else had systemd
 * read its files).
 */
export const putUnitFiles = (
	files: Record<string, string>,
	o: { reload?: () => Promise<unknown>; unread?: string } = {}
): Promise<boolean> => oneAtATime('unit-files', () => put(files, o));

async function put(
	files: Record<string, string>,
	{ reload = daemonReload, unread = UNREAD }: { reload?: () => Promise<unknown>; unread?: string }
): Promise<boolean> {
	const same = async ([path, text]: [string, string]): Promise<boolean> =>
		(await readFile(path, 'utf8').catch(() => null)) === text;
	let owed = (await readFile(unread, 'utf8').catch(() => null)) !== null;
	for (const file of Object.entries(files)) {
		if (await same(file)) continue;
		if (!owed) {
			await mkdir(dirname(unread), { recursive: true });
			await writeFile(unread, '');
			owed = true;
		}
		await mkdir(dirname(file[0]), { recursive: true, mode: 0o755 });
		await writeDurable(file[0], file[1]);
	}
	if (!owed) return false;
	await reload();
	await rm(unread, { force: true });
	return true;
}

/**
 * systemd counts the starts of a unit (five in ten seconds unless the unit says otherwise) and
 * refuses the next one: its guard against a service that keeps falling over. Settings saved a few
 * times in a row are not that, and the refused start leaves the service down: SSH with nobody able
 * to sign in, the VPN with the panel behind it. Called before a start or restart that a person
 * ordered, the count begins anew.
 */
export async function forgetStarts(...units: string[]): Promise<void> {
	if (units.length === 0) return;
	// a name systemd has not loaded is an error of its own (1), the others are still dealt with
	await exec('systemctl', ['reset-failed', '--', ...units], {
		timeoutMs: 30_000,
		okCodes: [0, 1]
	}).catch(() => undefined);
}
