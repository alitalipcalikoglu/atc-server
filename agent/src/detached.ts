// Work that must not end with the agent, nor with the panel's connection to it: a service of its
// own that systemd runs, writing to a file the agent reads along. The agent that started it may be
// replaced meanwhile (an update of the panel does that); the next one finds the service by its name
// and goes on reading. A package upgrade used to be a child of the agent, in the slice the next agent
// clears: an update of the panel, a dropped connection or the panel's own time limit ended apt in
// the middle of dpkg (audit 2026-12-23).
import { open, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { exec } from './exec.ts';
import { Lines, LINE_PIECE } from './lines.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

export type UnitState =
	| { state: 'none' }
	| { state: 'running' }
	/** `code`: what the program ended with (the signal's number when one ended it); never 0 for a failure. */
	| { state: 'ended'; code: number; result: string };

/** `systemctl show` (key=value lines) → what became of the unit. */
export function unitState(show: string): UnitState {
	const p: Record<string, string> = {};
	for (const line of show.split('\n')) {
		const i = line.indexOf('=');
		if (i > 0) p[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	if (!p.LoadState || p.LoadState === 'not-found') return { state: 'none' };
	const status = /^\d{1,3}$/.test(p.ExecMainStatus ?? '') ? Number(p.ExecMainStatus) : 0;
	const result = p.Result || 'success';
	if (p.ActiveState === 'failed') return { state: 'ended', code: status || 1, result };
	// RemainAfterExit: a program that ended well stays "active (exited)" until it is collected
	if (p.ActiveState === 'active' && p.SubState === 'exited')
		return { state: 'ended', code: status, result };
	if (['active', 'activating', 'deactivating', 'reloading'].includes(p.ActiveState ?? ''))
		return { state: 'running' };
	return { state: 'none' };
}

export async function readState(unit: string): Promise<UnitState> {
	const r = await exec(
		'systemctl',
		['show', '-p', 'LoadState,ActiveState,SubState,Result,ExecMainStatus', '--', unit],
		{ timeoutMs: 20_000 }
	);
	return unitState(r.stdout);
}

/** Takes away what is left of a run that ended; nothing happens when there is none. */
export async function forget(unit: string): Promise<void> {
	await exec('systemctl', ['stop', '--', unit], { timeoutMs: 60_000, okCodes: [0, 5] }).catch(
		() => undefined
	);
	await exec('systemctl', ['reset-failed', '--', unit], { timeoutMs: 20_000 }).catch(
		() => undefined
	);
}

export type DetachedOptions = {
	/** Where the program writes; emptied before it starts, readable by root only. */
	log: string;
	env?: Record<string, string>;
	/** Commands that run first; one that fails does not stop the run. Absolute paths, no `$` or `%`. */
	before?: readonly (readonly string[])[];
	/** More properties of the unit (`Nice=19`). */
	properties?: readonly string[];
};

/** The arguments of `systemd-run` for a run under `unit`. */
export function detachedArgs(
	unit: string,
	cmd: string,
	args: readonly string[],
	o: DetachedOptions
): string[] {
	for (const word of [cmd, ...args, ...(o.before ?? []).flat()])
		// systemd would replace them, and a unit file takes no line break
		if (/[$%\n\r]/.test(word))
			throw new AgentError('bad_request', 'a detached command takes no $, % or line break');
	// these are written into one line of the unit, where systemd cuts the words apart again
	for (const word of (o.before ?? []).flat())
		if (/[\s"'\\;]/.test(word) || word === '')
			throw new AgentError('bad_request', 'a first step takes plain words only');
	return [
		'--unit',
		unit,
		'--quiet',
		'--no-block',
		'--service-type=exec',
		// its end stays readable until the agent has read it
		'-p',
		'RemainAfterExit=yes',
		'-p',
		`StandardOutput=append:${o.log}`,
		'-p',
		`StandardError=append:${o.log}`,
		...(o.before ?? []).flatMap((c) => ['-p', `ExecStartPre=-${c.join(' ')}`]),
		...(o.properties ?? []).flatMap((p) => ['-p', p]),
		...Object.entries(o.env ?? {}).flatMap(([k, v]) => ['-E', `${k}=${v}`]),
		'--',
		cmd,
		...args
	];
}

/** Starts `cmd` as the service `unit`; what an earlier run under the name left is taken away first. */
export async function startDetached(
	unit: string,
	cmd: string,
	args: readonly string[],
	o: DetachedOptions
): Promise<void> {
	const run = detachedArgs(unit, cmd, args, o);
	await forget(unit);
	await writeFile(o.log, '', { mode: 0o600 });
	await exec('systemd-run', run, { timeoutMs: 60_000 });
}

export type FollowOptions = {
	/** Lines the reader has already: they are counted and handed on as `replayed`. */
	after?: number;
	onLine: (line: string, replayed: boolean) => void;
	/** Stops the reading, never the run. */
	signal: AbortSignal;
	lineMax?: number;
	/** Test hooks. */
	state?: (unit: string) => Promise<UnitState>;
	everyMs?: number;
};

/** How often the file is read, and every how many readings systemd is asked whether the run is over. */
const READ_MS = 500;
const STATE_EVERY = 4;

/**
 * Reads the run's output from its start and waits for its end. Resolves with how it ended, or with
 * null when the reader left (`signal`): the run goes on, and a later call reads on.
 */
export async function followDetached(
	unit: string,
	log: string,
	o: FollowOptions
): Promise<{ code: number; result: string; lines: number } | null> {
	const state = o.state ?? readState;
	const after = o.after ?? 0;
	let seen = 0;
	let offset = 0;
	const lines = new Lines((line) => o.onLine(line, seen++ < after), {
		max: o.lineMax ?? LINE_PIECE,
		cr: true
	});
	const chunk = Buffer.allocUnsafe(64 * 1024);
	const read = async (): Promise<void> => {
		const file = await open(log, 'r').catch(() => null);
		if (!file) return;
		try {
			for (;;) {
				const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
				if (bytesRead === 0) return;
				offset += bytesRead;
				lines.pushBytes(chunk.subarray(0, bytesRead));
			}
		} finally {
			await file.close();
		}
	};
	for (let round = 0; ; round++) {
		if (o.signal.aborted) return null;
		await read();
		if (round % STATE_EVERY === 0) {
			const now = await state(unit);
			if (now.state === 'none')
				throw new AgentError('not_found', `${unit} is gone and did not say how it ended`);
			if (now.state === 'ended') {
				// what it wrote between the last reading and its end
				await read();
				lines.end();
				return { code: now.code, result: now.result, lines: seen };
			}
		}
		await delay(o.everyMs ?? READ_MS, undefined, { signal: o.signal }).catch(() => undefined);
	}
}
