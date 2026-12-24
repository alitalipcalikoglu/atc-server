import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ apps: '', journal: [] as string[], calls: [] as string[][] }));
vi.mock('../../../src/lib/shared/paths.ts', async (actual) => ({
	...(await actual<object>()),
	get APPS_DIR() {
		return at.apps;
	}
}));
// whose folder it is is app-dir.test.ts's subject; here a folder named "loose" is the app's own
vi.mock('../app-dir.ts', async (actual) => ({
	...(await actual<object>()),
	logsHeld: (dir: string) => Promise.resolve(!dir.endsWith('/loose'))
}));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		at.calls.push([cmd, ...args]);
		const stdout = args.includes('--disk-usage') ? (at.journal.shift() ?? '') : '';
		return Promise.resolve({ code: 0, stdout, stderr: '' });
	}
}));
vi.mock('./docker.ts', () => ({
	containerLogFiles: () => Promise.resolve([]),
	inspectLogPath: (id: string) => Promise.resolve(id === 'known' ? join(at.apps, 'c.log') : null)
}));

import { appLogFiles, parseSize } from './logs.ts';
import { callOp } from './op-call.ts';

const logs = (app: string) => join(at.apps, app, 'logs');
const read = (app: string, file: string) => readFileSync(join(logs(app), file), 'utf8');

beforeEach(() => {
	at.apps = mkdtempSync(join(tmpdir(), 'atc-logs-'));
	at.journal = [];
	at.calls = [];
	for (const app of ['shop', 'loose']) mkdirSync(logs(app), { recursive: true });
	writeFileSync(join(logs('shop'), 'out.log'), 'x'.repeat(300));
	writeFileSync(join(logs('shop'), 'out.log.1'), 'old');
	writeFileSync(join(logs('shop'), 'error.log'), 'e'.repeat(10));
	writeFileSync(join(logs('shop'), 'notes.txt'), 'kept');
	writeFileSync(join(logs('loose'), 'out.log'), 'y'.repeat(900));
});

describe('log files of the apps', () => {
	it('reads the size journalctl prints', () => {
		expect(parseSize('Archived and active journals take up 56.0M in the file system.')).toBe(
			56 * 1024 ** 2
		);
		expect(parseSize('take up 1.5G in')).toBe(1.5 * 1024 ** 3);
		expect(parseSize('no size')).toBe(0);
	});

	it('counts log files only, and none in a folder the app could change', async () => {
		const r = await callOp('logs.usage', { parts: ['apps'] });
		expect(r).toEqual({ appsBytes: 313, dockerBytes: 0, journalBytes: 0, skipped: ['loose'] });
		expect(at.calls).toEqual([]);
	});

	// audit 2026-12-23: an app whose logs folder root may not write in was left out without a word:
	// its logs were neither limited nor cleared, "cleared" was the answer, and the disk filled up
	it('names the apps whose logs it leaves alone, in every answer about them', async () => {
		expect((await callOp('logs.trimApps', { maxBytes: 100, keep: 2 })).skipped).toEqual(['loose']);
		expect((await callOp('logs.clear', { target: 'apps' })).skipped).toEqual(['loose']);
		// an app without a logs folder has nothing that could be left out
		mkdirSync(join(at.apps, 'fresh'));
		expect((await appLogFiles()).skipped).toEqual(['loose']);
		// and when every folder is in order the answer carries no list at all
		rmSync(join(at.apps, 'loose'), { recursive: true });
		expect(await callOp('logs.clear', { target: 'apps' })).toEqual({ ok: true, freedBytes: 0 });
		expect(await callOp('logs.usage', { parts: ['journal'] })).not.toHaveProperty('skipped');
	});

	it('moves what is over the limit aside and keeps the given number of copies', async () => {
		expect(await callOp('logs.trimApps', { maxBytes: 100, keep: 2 })).toEqual({
			rotated: 1,
			skipped: ['loose']
		});
		expect(read('shop', 'out.log')).toBe('');
		// the copy is the end of the file, no longer than the limit: the copies are bounded too
		expect(read('shop', 'out.log.1')).toHaveLength(100);
		expect(read('shop', 'out.log.2')).toBe('old');
		writeFileSync(join(logs('shop'), 'out.log'), 'z'.repeat(200));
		await callOp('logs.trimApps', { maxBytes: 100, keep: 2 });
		expect(readdirSync(logs('shop')).sort()).toEqual([
			'error.log',
			'notes.txt',
			'out.log',
			'out.log.1',
			'out.log.2'
		]);
		expect(read('shop', 'out.log.2')).toHaveLength(100);
		expect(read('loose', 'out.log')).toHaveLength(900);
	});

	// audit 2026-12-23: the copy was the whole file, however far above the limit
	it('keeps the end of a log in its copy, the newest lines', async () => {
		writeFileSync(join(logs('shop'), 'out.log'), `${'a'.repeat(500)}the last line`);
		await callOp('logs.trimApps', { maxBytes: 13, keep: 2 });
		expect(read('shop', 'out.log.1')).toBe('the last line');
	});

	// audit 2026-12-23: with 7 copies kept and the setting lowered to 3, .4 to .7 stayed for good,
	// and a log below its limit never had the setting applied at all
	it('removes the copies above the number kept, also of a log that needs no rotation', async () => {
		for (let i = 1; i <= 7; i++) writeFileSync(join(logs('shop'), `error.log.${i}`), 'c');
		expect((await callOp('logs.trimApps', { maxBytes: 100_000, keep: 3 })).rotated).toBe(0);
		expect(
			readdirSync(logs('shop'))
				.filter((f) => f.startsWith('error.log'))
				.sort()
		).toEqual(['error.log', 'error.log.1', 'error.log.2', 'error.log.3']);
	});

	// audit 2026-12-23: pm2's own log was never limited and never counted
	it('limits and counts the log of pm2 itself, emptied in place', async () => {
		const own = join(at.apps, 'pm2.log');
		process.env.ATC_PM2_LOG = own;
		try {
			writeFileSync(own, 'p'.repeat(1000));
			expect((await callOp('logs.usage', { parts: ['apps'] })).appsBytes).toBe(1313);
			expect((await callOp('logs.trimApps', { maxBytes: 400, keep: 2 })).rotated).toBe(1);
			expect(readFileSync(own, 'utf8')).toBe('');
			expect(readFileSync(`${own}.1`, 'utf8')).toHaveLength(400);
		} finally {
			delete process.env.ATC_PM2_LOG;
		}
	});

	// audit 2026-12-23: one file that could not be rotated ended the run for every app after it
	it('goes on with the other files when one cannot be limited', async () => {
		mkdirSync(logs('zebra'), { recursive: true });
		writeFileSync(join(logs('zebra'), 'out.log'), 'z'.repeat(300));
		// a folder where the first copy belongs: this file cannot be rotated
		mkdirSync(join(logs('shop'), 'out.log.1x'));
		rmSync(join(logs('shop'), 'out.log.1'));
		mkdirSync(join(logs('shop'), 'out.log.1'));
		writeFileSync(join(logs('shop'), 'out.log.1', 'in'), '');
		const r = await callOp('logs.trimApps', { maxBytes: 100, keep: 1 });
		expect(r.failed).toHaveLength(1);
		expect(r.failed![0]).toContain('shop/logs/out.log');
		expect(r.rotated).toBe(1);
		expect(read('zebra', 'out.log')).toBe('');
	});

	it('clears without following a link out of the folder', async () => {
		const outside = join(at.apps, 'outside');
		writeFileSync(outside, 'precious');
		symlinkSync(outside, join(logs('shop'), 'link.log'));
		linkSync(outside, join(logs('shop'), 'hard.log'));
		const r = await callOp('logs.clear', { target: 'apps' });
		expect(r.freedBytes).toBe(313);
		expect(read('shop', 'out.log')).toBe('');
		expect(existsSync(join(logs('shop'), 'out.log.1'))).toBe(false);
		expect(read('shop', 'notes.txt')).toBe('kept');
		expect(readFileSync(outside, 'utf8')).toBe('precious');
	});

	it('says what clearing the journal freed, never less than nothing', async () => {
		at.journal = ['take up 80.0M in', 'take up 8.0M in'];
		expect((await callOp('logs.clear', { target: 'journal' })).freedBytes).toBe(72 * 1024 ** 2);
		expect(at.calls.map((c) => c[1])).toContain('--rotate');
		at.journal = ['take up 8.0M in', 'take up 16.0M in'];
		expect((await callOp('logs.clear', { target: 'journal' })).freedBytes).toBe(0);
	});

	it('refuses a container without a log file', async () => {
		await expect(callOp('logs.clear', { target: 'docker', id: 'unknown' })).rejects.toThrow(
			/no log file/
		);
	});
});
