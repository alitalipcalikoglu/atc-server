import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
	parseCrontab,
	parseRunLog,
	RECORDER_SCRIPT,
	serviceUnit,
	shellQuote,
	taskScript,
	timerUnit,
	type TaskSpec
} from './tasks.ts';

const task: TaskSpec = {
	id: 'nightly-report',
	user: 'app-shop',
	cwd: '/srv/apps/shop/current',
	script: 'npm run report',
	env: { DATABASE_URL: "postgres://u:p'w@x/db", MULTI: 'a\nb' },
	calendars: ['*-*-* 03:30:00'],
	timeoutSec: 3600,
	persistent: true,
	enabled: true
};

describe('scheduled task units', () => {
	it('quotes the environment so any value reaches the command unchanged', () => {
		const script = taskScript(task);
		const out = execFileSync('bash', [
			'-c',
			`${script.replace('npm run report', 'printf "%s|%s" "$DATABASE_URL" "$MULTI"')}`
		]);
		expect(out.toString()).toBe("postgres://u:p'w@x/db|a\nb");
		expect(shellQuote("it's")).toBe(`'it'\\''s'`);
	});

	it('runs as the user in the background slice and records each run as root', () => {
		const unit = serviceUnit(task);
		expect(unit).toContain('User=app-shop');
		expect(unit).toContain(
			'ExecStartPre=+/usr/local/lib/atc-server/task-record start nightly-report'
		);
		expect(unit).toContain(
			'ExecStopPost=+/usr/local/lib/atc-server/task-record stop nightly-report'
		);
		expect(unit).toContain('Slice=system-atcworker.slice');
		expect(unit).toContain('TimeoutStartSec=3600');
		expect(serviceUnit({ ...task, cwd: '/srv/100%' })).toContain('WorkingDirectory=/srv/100%%');
		expect(timerUnit({ ...task, calendars: ['Mon *-*-* 01:00:00', '*-*-01 01:00:00'] })).toContain(
			'OnCalendar=Mon *-*-* 01:00:00\nOnCalendar=*-*-01 01:00:00\nPersistent=true'
		);
	});

	it('pairs the recorded starts and ends', () => {
		const a = 'a'.repeat(32);
		const b = 'b'.repeat(32);
		const log = [
			`{"inv":"${a}","event":"start","at":"2026-12-19T03:30:00Z"}`,
			`{"inv":"${a}","event":"stop","at":"2026-12-19T03:31:00Z","result":"exit-code","status":"3"}`,
			`{"inv":"${b}","event":"start","at":"2026-12-19T04:30:00Z"}`,
			'garbage',
			'{"inv":"../x","event":"start"}'
		].join('\n');
		expect(parseRunLog('t', log)).toEqual([
			{
				id: 't',
				inv: a,
				startedAt: '2026-12-19T03:30:00Z',
				finishedAt: '2026-12-19T03:31:00Z',
				result: 'exit-code',
				code: 3
			},
			{
				id: 't',
				inv: b,
				startedAt: '2026-12-19T04:30:00Z',
				finishedAt: null,
				result: null,
				code: null
			}
		]);
	});

	it('the recorder is valid shell', () => {
		expect(() => execFileSync('sh', ['-n'], { input: RECORDER_SCRIPT })).not.toThrow();
	});

	it('reads crontab job lines with and without a user column', () => {
		const system = [
			'SHELL=/bin/sh',
			'# m h dom mon dow user command',
			'17 * * * * root cd / && run-parts --report /etc/cron.hourly',
			'*/5 * * * * www-data php /var/www/cron.php',
			'@daily root /usr/local/bin/cleanup --all'
		].join('\n');
		expect(parseCrontab(system, true)).toEqual([
			{
				line: 3,
				text: '17 * * * * root cd / && run-parts --report /etc/cron.hourly',
				user: 'root',
				schedule: '17 * * * *',
				command: 'cd / && run-parts --report /etc/cron.hourly'
			},
			{
				line: 4,
				text: '*/5 * * * * www-data php /var/www/cron.php',
				user: 'www-data',
				schedule: '*/5 * * * *',
				command: 'php /var/www/cron.php'
			},
			{
				line: 5,
				text: '@daily root /usr/local/bin/cleanup --all',
				user: 'root',
				schedule: '0 0 * * *',
				command: '/usr/local/bin/cleanup --all'
			}
		]);
		expect(parseCrontab('0 1 * * 1 ~/backup.sh\n', false, 'alice')).toEqual([
			{
				line: 1,
				text: '0 1 * * 1 ~/backup.sh',
				user: 'alice',
				schedule: '0 1 * * 1',
				command: '~/backup.sh'
			}
		]);
	});
});
