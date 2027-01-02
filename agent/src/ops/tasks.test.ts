import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { parseShows } from '../os/units.ts';
import { appendFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { shellQuote } from '../../../src/lib/shared/shell-quote.ts';
import {
	cronCommand,
	parseCrontab,
	parseRunLog,
	readRunLog,
	RECORDER_SCRIPT,
	serviceUnit,
	unitStatesOf,
	timersOnOf,
	taskMemory,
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
		// regression: `-`: a record that cannot be written (a full disk) does not keep the
		// task from running
		expect(unit).toContain(
			'ExecStartPre=-+/usr/local/lib/atc-server/task-record start nightly-report'
		);
		expect(unit).toContain(
			'ExecStopPost=-+/usr/local/lib/atc-server/task-record stop nightly-report'
		);
		// regression: a ceiling of its own, and the first to go when memory runs out
		expect(unit).toContain(`MemoryMax=${taskMemory()}`);
		expect(unit).toContain('OOMScoreAdjust=900');
		expect(taskMemory(1024 ** 3)).toBe(512 * 1024 ** 2);
		expect(taskMemory(16 * 1024 ** 3)).toBe(8 * 1024 ** 3);
		// a slice of their own: the workers' slice is cleared of what the last agent left
		expect(unit).toContain('Slice=system-atctask.slice');
		expect(unit).toContain('TimeoutStartSec=3600');
		expect(serviceUnit({ ...task, cwd: '/srv/100%' })).toContain('WorkingDirectory=/srv/100%%');
		// the processes of the others are not its business, whether or not it has a TMPDIR
		expect(unit).toContain('\nProtectProc=invisible\n');
		expect(serviceUnit({ ...task, user: 'root' })).not.toContain('ProtectProc');
		// regression: a task of no app that watches the processes of others saw none any more
		expect(serviceUnit({ ...task, cwd: '/home/ops' })).not.toContain('ProtectProc');
		expect(serviceUnit(task, { TMPDIR: '/srv/apps/a%b/tmp' })).toContain(
			'\nEnvironment="TMPDIR=/srv/apps/a%%b/tmp"\nProtectProc=invisible\n'
		);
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
				command: 'cd / && run-parts --report /etc/cron.hourly',
				env: {}
			},
			{
				line: 4,
				text: '*/5 * * * * www-data php /var/www/cron.php',
				user: 'www-data',
				schedule: '*/5 * * * *',
				command: 'php /var/www/cron.php',
				env: {}
			},
			{
				line: 5,
				text: '@daily root /usr/local/bin/cleanup --all',
				user: 'root',
				schedule: '0 0 * * *',
				command: '/usr/local/bin/cleanup --all',
				env: {}
			}
		]);
		expect(parseCrontab('0 1 * * 1 ~/backup.sh\n', false, 'alice')).toEqual([
			{
				line: 1,
				text: '0 1 * * 1 ~/backup.sh',
				user: 'alice',
				schedule: '0 1 * * 1',
				command: '~/backup.sh',
				env: {}
			}
		]);
	});
});

// regression: a line lost the variables set above it, the spacing inside its quotes and what cron
// makes of a percent sign, so the moved task did something else
// regression: the panel could not tell a task that runs from one that does not, nor a run
// the timer started from one that left no record
describe('what systemd says of the task units', () => {
	it('reads the tasks that run and when each timer last fired', () => {
		const out = [
			'Id=atc-task-report.service\nActiveState=activating',
			'Id=atc-task-clean.service\nActiveState=inactive\nResult=exit-code',
			'Id=atc-task-report.timer\nActiveState=active\nLastTriggerUSec=@1798100000',
			'Id=atc-task-clean.timer\nActiveState=active\nLastTriggerUSec=',
			'Id=other.timer\nActiveState=active\nLastTriggerUSec=@5'
		].join('\n\n');
		expect(unitStatesOf(parseShows(out))).toEqual({
			active: ['report'],
			triggers: { report: new Date(1798100000 * 1000).toISOString() },
			// what is known of a run that left no record of its own
			results: { clean: 'exit-code' }
		});
		expect(unitStatesOf(parseShows(''))).toEqual({ active: [], triggers: {}, results: {} });
	});
});

describe('a crontab line as cron runs it', () => {
	it('carries the variables above it, not those of cron itself or below it', () => {
		const text = [
			'PATH=/opt/tools/bin:/usr/bin',
			'MAILTO=me@example.test',
			'LABEL = "two words"',
			"1 * * * * printf 'a   b'",
			'LATE=1',
			'2 * * * * true'
		].join('\n');
		const [first, second] = parseCrontab(text, false, 'alice');
		expect(first).toMatchObject({
			command: "printf 'a   b'",
			env: { PATH: '/opt/tools/bin:/usr/bin', LABEL: 'two words' }
		});
		expect(second!.env.LATE).toBe('1');
		expect(second!.env.MAILTO).toBeUndefined();
	});

	it('reads percent signs as cron does', () => {
		const run = (line: string) =>
			execFileSync('bash', ['-c', cronCommand(line)], { encoding: 'utf8' });
		expect(run('echo 100\\%')).toBe('100%\n');
		expect(run('cat%one%two $HOME')).toBe('one\ntwo $HOME\n');
	});
});

describe('readRunLog', () => {
	const inv = (n: number): string => n.toString(16).padStart(32, '0');
	const start = (n: number): string =>
		`{"inv":"${inv(n)}","event":"start","at":"2026-12-19T10:0${n}:00Z"}\n`;
	const stop = (n: number): string =>
		`{"inv":"${inv(n)}","event":"stop","at":"2026-12-19T10:0${n}:30Z","result":"success","status":"0"}\n`;

	it('reads only what was added, holds an unfinished run back and rereads a trimmed log', async () => {
		const dir = tempDir('runlog-');
		const f = join(dir, 't.jsonl');
		try {
			await writeFile(f, start(1) + stop(1) + start(2));
			const a = await readRunLog('t', f, undefined);
			expect(a.runs.map((r) => r.inv)).toEqual([inv(1)]);
			// nothing new: nothing read
			const same = await readRunLog('t', f, a.cursor!);
			expect(same.runs).toEqual([]);
			await appendFile(f, stop(2) + start(3).slice(0, 20)); // the last line is half written
			const b = await readRunLog('t', f, a.cursor!);
			expect(b.runs).toEqual([
				expect.objectContaining({ inv: inv(2), startedAt: '2026-12-19T10:02:00Z', code: 0 })
			]);
			await appendFile(f, start(3).slice(20) + stop(3));
			const c = await readRunLog('t', f, b.cursor!);
			expect(c.runs.map((r) => r.inv)).toEqual([inv(3)]);
			// trimmed by the recorder: a new file, read whole
			await writeFile(`${f}.tmp`, stop(3) + start(4) + stop(4));
			await rename(`${f}.tmp`, f);
			const d = await readRunLog('t', f, c.cursor!);
			// the end of run 3 is there again without its start; the panel already stored it
			expect(d.runs.map((r) => r.inv)).toEqual([inv(3), inv(4)]);
			await rm(f);
			expect(await readRunLog('t', f, d.cursor!)).toEqual({ runs: [], cursor: null });
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

// regression: a "disable" that answered 1 counted as "the timer was not there"; a task the
// owner had switched off went on running at its times, and the panel showed it as off
describe('the timers that are still on after they were switched off', () => {
	it('are those that wait for their time or start with the server', () => {
		const out = [
			'Id=atc-task-report.timer\nActiveState=active\nUnitFileState=disabled',
			'Id=atc-task-clean.timer\nActiveState=inactive\nUnitFileState=enabled',
			'Id=atc-task-gone.timer\nActiveState=inactive\nUnitFileState=',
			'Id=atc-task-off.timer\nActiveState=inactive\nUnitFileState=disabled',
			'Id=other.timer\nActiveState=active\nUnitFileState=enabled'
		].join('\n\n');
		expect(timersOnOf(parseShows(out))).toEqual(['clean', 'report']);
		expect(timersOnOf(parseShows(''))).toEqual([]);
	});
});
