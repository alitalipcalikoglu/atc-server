import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	ensureWatchdog,
	WATCHDOG_LAST,
	WATCHDOG_UNITS,
	watchdogEnds,
	withWatchdog
} from './watchdog-units.ts';

const install = new URL('../../install/', import.meta.url).pathname;
let to: string;
beforeEach(async () => {
	to = await mkdtemp(join(tmpdir(), 'wd-'));
});
afterEach(() => rm(to, { recursive: true, force: true }));

/** A systemctl that remembers what it was asked and answers `is-…` from `state`. */
const fake = (state: { active: boolean; enabled: boolean }) => {
	const calls: string[] = [];
	const systemctl = (args: string[]) => {
		calls.push(args.join(' '));
		if (args[0] === 'is-active') return Promise.resolve({ code: state.active ? 0 : 3 });
		if (args[0] === 'is-enabled') return Promise.resolve({ code: state.enabled ? 0 : 1 });
		if (args[0] === 'enable') Object.assign(state, { active: true, enabled: true });
		return Promise.resolve({ code: 0 });
	};
	return { calls, systemctl };
};

// regression: nothing looked whether the panel or the agent still answered
describe('the units of the watchdog', () => {
	it('are put in place and the timer started, once', async () => {
		const state = { active: false, enabled: false };
		const { calls, systemctl } = fake(state);
		expect(await ensureWatchdog({ from: install, to, systemctl, unread: join(to, 'unread') })).toBe(
			true
		);
		for (const unit of WATCHDOG_UNITS)
			expect(await readFile(join(to, unit), 'utf8')).toBe(
				await readFile(join(install, unit), 'utf8')
			);
		expect(calls).toContain('daemon-reload');
		expect(calls).toContain('enable --now atc-watchdog.timer');
		calls.length = 0;
		expect(await ensureWatchdog({ from: install, to, systemctl, unread: join(to, 'unread') })).toBe(
			false
		);
		expect(calls).toEqual([
			'is-active --quiet atc-watchdog.timer',
			'is-enabled --quiet atc-watchdog.timer'
		]);
	});

	// (the reading is owed, the guard is not put off for it)
	it('start the timer although systemd could not read them now', async () => {
		const state = { active: false, enabled: false };
		const { calls, systemctl } = fake(state);
		const broken: typeof systemctl = (args) =>
			args[0] === 'daemon-reload' ? Promise.resolve({ code: 1 }) : systemctl(args);
		const unread = join(to, 'unread');
		await expect(ensureWatchdog({ from: install, to, systemctl: broken, unread })).rejects.toThrow(
			'daemon-reload'
		);
		expect(calls).toContain('enable --now atc-watchdog.timer');
		expect(await ensureWatchdog({ from: install, to, systemctl, unread })).toBe(true);
		expect(calls).toContain('daemon-reload');
	});

	it('follow the release, and a timer somebody stopped is started again', async () => {
		const state = { active: true, enabled: true };
		const { calls, systemctl } = fake(state);
		await ensureWatchdog({ from: install, to, systemctl, unread: join(to, 'unread') });
		await writeFile(join(to, 'atc-watchdog.timer'), 'old');
		calls.length = 0;
		expect(await ensureWatchdog({ from: install, to, systemctl, unread: join(to, 'unread') })).toBe(
			true
		);
		expect(calls).toContain('daemon-reload');
		expect(calls).toContain('restart atc-watchdog.timer');
		state.active = false;
		calls.length = 0;
		expect(await ensureWatchdog({ from: install, to, systemctl, unread: join(to, 'unread') })).toBe(
			true
		);
		expect(calls).not.toContain('daemon-reload');
		expect(calls).toContain('enable --now atc-watchdog.timer');
	});

	it('say what they need to: every minute, the script of the running release, quiet without it', async () => {
		const service = await readFile(join(install, 'atc-watchdog.service'), 'utf8');
		const timer = await readFile(join(install, 'atc-watchdog.timer'), 'utf8');
		expect(timer).toMatch(/^OnUnitActiveSec=1min$/m);
		expect(timer).toMatch(/^WantedBy=timers\.target$/m);
		expect(service).toMatch(/^Type=oneshot$/m);
		expect(service).toMatch(/^ExecStart=.*\/opt\/atc-server\/current\/install\/watchdog\.mjs$/m);
		expect(service).toMatch(
			/^ConditionPathExists=\/opt\/atc-server\/current\/install\/watchdog\.mjs$/m
		);
		// where the agent reads what the watchdog did
		expect(service).toMatch(/^RuntimeDirectory=atc-watchdog$/m);
		expect(service).toMatch(/^RuntimeDirectoryPreserve=yes$/m);
		const script = await readFile(join(install, 'watchdog.mjs'), 'utf8');
		expect(script).toContain(`LAST_FILE = '${WATCHDOG_LAST}'`);
	});
});

describe('an end the watchdog brought about', () => {
	const at = '2026-12-24T10:00:00.000Z';
	const ms = Date.parse(at);

	it('is named so, where systemd saw only a signal', () => {
		expect(withWatchdog({ reason: 'killed', at }, ms - 2000)).toEqual({ reason: 'watchdog', at });
		expect(withWatchdog(null, ms)).toEqual({ reason: 'watchdog', at });
	});

	it('leaves another end of the same unit as it is', () => {
		const oom = { reason: 'oom-kill', at };
		expect(withWatchdog(oom, undefined)).toBe(oom);
		expect(withWatchdog(oom, ms - 3_600_000)).toBe(oom);
	});

	it('is read from the note of the watchdog, whatever stands in it', async () => {
		const file = join(to, 'last.json');
		expect((await watchdogEnds(file)).size).toBe(0);
		await writeFile(file, JSON.stringify({ 'atc-panel.service': at, 'x.service': 5, y: 'no' }));
		expect([...(await watchdogEnds(file))]).toEqual([['atc-panel.service', ms]]);
		await writeFile(file, 'not json');
		expect((await watchdogEnds(file)).size).toBe(0);
	});
});
