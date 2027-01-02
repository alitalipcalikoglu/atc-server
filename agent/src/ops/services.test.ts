import { describe, expect, it } from 'vitest';
import {
	ACTION_WAIT_MAX_MS,
	actionWaitMs,
	parseSpan,
	cpuMsOf,
	endOf,
	mergeServices,
	numOrNull,
	startedAt
} from './services.ts';
import { parseJournalLines } from './journal.ts';
import { startOf } from '../proc-stat.ts';
import { parsePs } from './processes.ts';
import { spawn } from 'node:child_process';
import { callOp } from './op-call.ts';
import { parseAptList } from '../os/apt.ts';

// regression: a service that took longer to stop than the wait was reported as failed
describe('how long a service action is waited for', () => {
	it('reads the spans systemd prints', () => {
		expect(parseSpan('1min 30s')).toBe(90_000);
		expect(parseSpan('500ms')).toBe(500);
		expect(parseSpan('2h')).toBe(7_200_000);
		expect(parseSpan('infinity')).toBe(Infinity);
		expect(parseSpan(undefined)).toBe(Infinity);
	});

	it('follows the limits of the unit and never passes the longest wait', () => {
		const quick = { TimeoutStartUSec: '10s', TimeoutStopUSec: '5s' };
		expect(actionWaitMs('stop', quick)).toBe(10_000);
		expect(actionWaitMs('start', quick)).toBe(15_000);
		expect(actionWaitMs('restart', quick)).toBe(20_000);
		const slow = { TimeoutStartUSec: '1min 30s', TimeoutStopUSec: 'infinity' };
		expect(actionWaitMs('stop', slow)).toBe(ACTION_WAIT_MAX_MS);
		expect(actionWaitMs('restart', slow)).toBe(ACTION_WAIT_MAX_MS);
	});
});

// regression: a call meant for services could turn the server off or stop the panel
describe('what a service action never reaches', () => {
	it.each([
		['poweroff.target', 'restart'],
		['backup.timer', 'stop'],
		['systemd-poweroff.service', 'start'],
		['systemd-reboot', 'start'],
		['rescue.service', 'restart'],
		['atc-panel', 'stop'],
		['atc-agent.service', 'disable']
	] as const)('refuses %s (%s)', async (name, action) => {
		await expect(callOp('service.action', { name, action })).rejects.toMatchObject({
			code: expect.stringMatching(/^(forbidden|bad_request)$/) as string
		});
	});
});

describe('services parsers', () => {
	it('merges list-units with unit-file states and drops templates', () => {
		const units = [
			{
				unit: 'ssh.service',
				load: 'loaded',
				active: 'active',
				sub: 'running',
				description: 'OpenBSD Secure Shell server'
			},
			{
				unit: 'getty@tty1.service',
				load: 'loaded',
				active: 'active',
				sub: 'running',
				description: 'Getty'
			},
			{ unit: 'cron.timer', load: 'loaded', active: 'active', sub: 'waiting', description: 'timer' }
		];
		const files = [{ unit_file: 'ssh.service', state: 'enabled' }];
		expect(mergeServices(units, files)).toEqual([
			{
				name: 'ssh.service',
				description: 'OpenBSD Secure Shell server',
				load: 'loaded',
				active: 'active',
				sub: 'running',
				enabled: 'enabled'
			}
		]);
	});
	// the VPN's own service has an instance name: it was not in the list, so its failure was not told
	it('lists the instances of a template, the system ones only when they failed', () => {
		const unit = (name: string, active = 'active', sub = 'running') => ({
			unit: name,
			load: 'loaded',
			active,
			sub,
			description: name
		});
		const listed = mergeServices(
			[
				unit('wg-quick@wg0.service', 'failed', 'failed'),
				unit('postgresql@16-main.service'),
				unit('user@1000.service'),
				unit('systemd-fsck@dev-vda2.service', 'failed', 'failed')
			],
			[{ unit_file: 'wg-quick@.service', state: 'enabled' }]
		);
		expect(listed.map((s) => [s.name, s.enabled])).toEqual([
			['postgresql@16-main.service', 'unknown'],
			['systemd-fsck@dev-vda2.service', 'unknown'],
			['wg-quick@wg0.service', 'enabled']
		]);
	});
	it('parses ps rows', () => {
		const text =
			'    PID    PPID USER     %CPU %MEM   RSS     ELAPSED STAT COMMAND  COMMAND\n      1       0 root      0.1  0.3 11520    01:02:03 Ss   systemd  /sbin/init splash\n   4242       1 atc-panel 12.5  2.0 81920       05:00 Sl   node     node build/index.js\n';
		const rows = parsePs(text);
		expect(rows).toHaveLength(2);
		expect(rows[1]).toMatchObject({
			pid: 4242,
			user: 'atc-panel',
			cpuPct: 12.5,
			rssBytes: 81920 * 1024,
			command: 'node',
			args: 'node build/index.js'
		});
	});
	it('parses journal json lines, decoding byte-array messages and stripping ANSI', () => {
		const lines = [
			JSON.stringify({
				__CURSOR: 'c1',
				__REALTIME_TIMESTAMP: '1765700000123456',
				PRIORITY: '6',
				_SYSTEMD_UNIT: 'ssh.service',
				SYSLOG_IDENTIFIER: 'sshd',
				_PID: '77',
				MESSAGE: 'Accepted publickey'
			}),
			JSON.stringify({
				__CURSOR: 'c2',
				__REALTIME_TIMESTAMP: '1765700001000000',
				PRIORITY: '3',
				MESSAGE: [27, 91, 51, 49, 109, 98, 97, 100, 27, 91, 48, 109]
			}),
			'{broken'
		].join('\n');
		const e = parseJournalLines(lines);
		expect(e).toHaveLength(2);
		expect(e[0]).toMatchObject({
			cursor: 'c1',
			at: '2025-12-14T08:13:20.123Z',
			priority: 6,
			unit: 'ssh.service',
			pid: 77,
			message: 'Accepted publickey'
		});
		expect(e[1]).toMatchObject({ priority: 3, unit: null, pid: null, message: 'bad' });
	});
	// regression: anybody who may log wrote one record that shut the page of the
	// system log: a level that is none, the same field twice, a time that is no number
	it('shows a journal record with an odd level or a field twice, and skips only what has no time', () => {
		const record = (more: Record<string, unknown>) =>
			JSON.stringify({ __CURSOR: 'c', __REALTIME_TIMESTAMP: '1765700000123456', ...more });
		const e = parseJournalLines(
			[
				record({ PRIORITY: '9', MESSAGE: 'nine' }),
				record({ PRIORITY: 'emerg', MESSAGE: 'a word' }),
				record({ PRIORITY: '-1', MESSAGE: 'below' }),
				record({ PRIORITY: '2.5', MESSAGE: 'a fraction' }),
				record({ PRIORITY: ['6', '3'], MESSAGE: ['first', 'last'] }),
				record({ PRIORITY: 4, _PID: 12, MESSAGE: null }),
				record({ PRIORITY: '', MESSAGE: [[104, 105], 'second'] }),
				record({ _PID: '99999999999999999999', MESSAGE: 'a pid that is none' }),
				JSON.stringify({ __CURSOR: 'c', __REALTIME_TIMESTAMP: 'soon', MESSAGE: 'no time' }),
				JSON.stringify({ __CURSOR: 'c', __REALTIME_TIMESTAMP: '9'.repeat(30), MESSAGE: 'no time' }),
				JSON.stringify({ __CURSOR: ['a', 'b'], __REALTIME_TIMESTAMP: '1765700000123456' }),
				'[1, 2]',
				'null'
			].join('\n')
		);
		expect(e.map((x) => [x.priority, x.message, x.pid])).toEqual([
			[6, 'nine', null],
			[6, 'a word', null],
			[6, 'below', null],
			[6, 'a fraction', null],
			[3, 'last', null],
			[4, '', 12],
			[6, 'second', null],
			[6, 'a pid that is none', null],
			[6, '', null]
		]);
		expect(e.at(-1)?.cursor).toBe('b');
	});

	it('parses apt list --upgradable', () => {
		const text =
			'Listing... Done\nopenssl/jammy-security 3.0.2-0ubuntu1.20 arm64 [upgradable from: 3.0.2-0ubuntu1.18]\ncurl/jammy-updates 7.81.0-1ubuntu1.21 arm64 [upgradable from: 7.81.0-1ubuntu1.20]\n';
		expect(parseAptList(text)).toEqual([
			{
				name: 'openssl',
				candidate: '3.0.2-0ubuntu1.20',
				current: '3.0.2-0ubuntu1.18',
				security: true
			},
			{
				name: 'curl',
				candidate: '7.81.0-1ubuntu1.21',
				current: '7.81.0-1ubuntu1.20',
				security: false
			}
		]);
	});
});

// regression: a unit that never ran ("n/a") and a zone written as a name ("CET") made the agent
// throw "Invalid time value", and the service page answered 500
// regression: after 104 days of processor time the nanoseconds were more than a
// number holds exactly, the answer failed its check and the page of the service did not open
it('gives processor time in milliseconds however long a service has run, and no number for none', () => {
	expect(cpuMsOf('1250000000')).toBe(1250);
	expect(cpuMsOf('999999')).toBe(0);
	// ten years of one processor
	expect(cpuMsOf('315360000000000000')).toBe(315_360_000_000);
	expect(Number.isSafeInteger(cpuMsOf('18446744073709551614'))).toBe(true);
	for (const none of [undefined, '', '[not set]', '18446744073709551615', '-1', '1e9'])
		expect(cpuMsOf(none)).toBeNull();
	expect(numOrNull('48')).toBe(48);
	for (const none of [undefined, '', '[not set]', 'infinity', '18446744073709551615'])
		expect(numOrNull(none)).toBeNull();
});

it('reads why a unit ended last from what systemd wrote about it', () => {
	const line = (message: string, i: number) => ({ at: `2026-12-24T10:00:0${i}.000Z`, message });
	const killed = [
		'Started ATC Server panel.',
		'atc-panel.service: A process of this unit has been killed by the OOM killer.',
		'atc-panel.service: Main process exited, code=killed, status=9/KILL',
		"atc-panel.service: Failed with result 'oom-kill'.",
		'atc-panel.service: Scheduled restart job, restart counter is at 1.',
		'Started ATC Server panel.'
	].map(line);
	expect(endOf(killed)).toEqual({ reason: 'oom-kill', at: '2026-12-24T10:00:03.000Z' });
	// the newest failure, not the first
	const twice = [...killed, line("atc-panel.service: Failed with result 'exit-code'.", 6)];
	expect(endOf(twice)?.reason).toBe('exit-code');
	// ended with no error and started again by the rule of the unit
	const clean = [
		'atc-agent.service: Main process exited, code=exited, status=0/SUCCESS',
		'atc-agent.service: Deactivated successfully.',
		'atc-agent.service: Scheduled restart job, restart counter is at 1.'
	].map(line);
	expect(endOf(clean)).toEqual({ reason: 'exit', at: '2026-12-24T10:00:00.000Z' });
	expect(endOf(['Started ATC Server panel.'].map(line))).toBeNull();
	expect(endOf([])).toBeNull();
});

it('reads the start time from the monotonic clock, or not at all', () => {
	const now = Date.parse('2026-12-19T14:00:00Z');
	// up 1000 s, started 400 s after boot: 600 s ago
	expect(
		startedAt(
			{
				ExecMainStartTimestampMonotonic: '400000000',
				ExecMainStartTimestamp: 'Sat 2026-12-19 14:50:00 CET'
			},
			1000,
			now
		)
	).toBe('2026-12-19T13:50:00.000Z');
	expect(
		startedAt({ ExecMainStartTimestampMonotonic: '0', ExecMainStartTimestamp: 'n/a' }, 1000, now)
	).toBeNull();
	expect(
		startedAt({ ExecMainStartTimestamp: 'Sat 2026-12-19 17:00:00 CET' }, 1000, now)
	).toBeNull();
	expect(startedAt({ ExecMainStartTimestamp: 'Sat 2026-12-19 17:00:00 +03' }, 1000, now)).toBe(
		'2026-12-19T14:00:00.000Z'
	);
});

// regression: a page left open ended whatever process had the number by then
describe('ending a process', () => {
	it('ends the one that was shown, never another one with its number', async () => {
		const child = spawn('sleep', ['60']);
		const ended = new Promise((resolve) => child.once('exit', (_, signal) => resolve(signal)));
		const pid = child.pid!;
		const start = (await startOf(pid))!;
		expect(start).toMatch(/^\d+$/);
		await expect(
			callOp('process.kill', { pid, signal: 'KILL', start: String(Number(start) - 1) })
		).rejects.toMatchObject({ code: 'not_found' });
		expect(child.exitCode).toBeNull();
		await callOp('process.kill', { pid, signal: 'KILL', start });
		expect(await ended).toBe('SIGKILL');
		expect(await startOf(pid)).toBeNull();
	});
});
