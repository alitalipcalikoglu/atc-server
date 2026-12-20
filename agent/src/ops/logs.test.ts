import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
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

import { parseSize } from './logs.ts';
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
		expect(r).toEqual({ appsBytes: 313, dockerBytes: 0, journalBytes: 0 });
		expect(at.calls).toEqual([]);
	});

	it('moves what is over the limit aside and keeps the given number of copies', async () => {
		expect(await callOp('logs.trimApps', { maxBytes: 100, keep: 2 })).toEqual({ rotated: 1 });
		expect(read('shop', 'out.log')).toBe('');
		expect(read('shop', 'out.log.1')).toHaveLength(300);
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
		expect(read('shop', 'out.log.2')).toHaveLength(300);
		expect(read('loose', 'out.log')).toHaveLength(900);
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
