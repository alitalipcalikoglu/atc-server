import { describe, expect, it } from 'vitest';
import { mergeServices, parseJournalLines, parsePs, parseShow, startedAt } from './services.ts';
import { parseAptList } from '../os/apt.ts';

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
	it('parses systemctl show output', () => {
		expect(
			parseShow('Id=ssh.service\nMainPID=123\nFragmentPath=/lib/systemd/system/ssh.service\n')
		).toEqual({
			Id: 'ssh.service',
			MainPID: '123',
			FragmentPath: '/lib/systemd/system/ssh.service'
		});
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
