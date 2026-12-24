import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { limited, notBack, parseEnviron, tailLines } from './pm2.ts';

test('the log of a start leaves out what was there before it', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'atc-pm2-'));
	const file = join(dir, 'err.log');
	const old = 'old error\n';
	await writeFile(file, `${old}new 1\nnew 2\nnew 3\n`);
	expect(await tailLines(file, 2)).toEqual(['new 2', 'new 3']);
	expect(await tailLines(file, 10, old.length)).toEqual(['new 1', 'new 2', 'new 3']);
	expect(await tailLines(file, 2, old.length)).toEqual(['new 2', 'new 3']);
	// nothing new, and a log that was rotated meanwhile
	expect(await tailLines(file, 10, old.length + 18)).toEqual([]);
	expect(await tailLines(file, 10, 999)).toEqual(['old error', 'new 1', 'new 2', 'new 3']);
	await rm(dir, { recursive: true });
});

test('a process environment block becomes KEY=value entries', () => {
	const block = Buffer.from('PATH=/usr/bin\0EMPTY=\0A=b=c\0garbage\0\0');
	expect(parseEnviron(block)).toEqual(['PATH=/usr/bin', 'EMPTY=', 'A=b=c']);
});

test('after a restart of pm2 only apps that ran before and run no more are missing', () => {
	const p = (name: string, status: string, pid = status === 'online' ? 9 : 0) => ({
		name,
		pm_id: 0,
		pid,
		pm2_env: { status }
	});
	const before = [p('a', 'online'), p('b', 'online'), p('b', 'online'), p('c', 'stopped')];
	expect(notBack(before, [p('a', 'online'), p('b', 'online'), p('c', 'stopped')])).toEqual([]);
	expect(notBack(before, [p('a', 'errored'), p('c', 'stopped')])).toEqual(['a', 'b']);
});

test('holds the limit of a process that has one, unless the runner of its instances does', () => {
	const d = (name: string, env: Record<string, unknown>) =>
		({ name, pm2_env: env }) as unknown as Parameters<typeof limited>[0][number];
	const list = [
		d('plain', { max_memory_restart: 100 * 1024 * 1024 }),
		d('no-limit', {}),
		d('zero', { max_memory_restart: 0 })
	];
	expect(limited(list).map((p) => p.name)).toEqual(['plain']);
	expect(limited([])).toEqual([]);
});
