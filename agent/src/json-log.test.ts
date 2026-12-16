import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diskSize, emptyJsonLog, parseJsonLog, tailJsonLog } from './json-log.ts';

const rec = (log: string, stream = 'stdout') =>
	`${JSON.stringify({ log, stream, time: '2026-12-16T16:00:00Z' })}\n`;
const lines = (n: number, name = 'line') =>
	Array.from({ length: n }, (_, i) => rec(`${name}${i + 1}\n`)).join('');

describe('json log', () => {
	let dir: string;
	let path: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'atc-json-log-'));
		path = join(dir, 'c-json.log');
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));
	const tail = async (n: number) => (await tailJsonLog(path, n)).map((r) => r.line);

	it('reads the last lines across chunks and from the rotated copy', async () => {
		await writeFile(`${path}.1`, lines(3, 'old'));
		await writeFile(path, lines(9000));
		expect(await tail(2)).toEqual(['line8999', 'line9000']);
		expect(await tail(5000)).toHaveLength(5000);
		await writeFile(path, lines(1));
		expect(await tail(3)).toEqual(['old2', 'old3', 'line1']);
	});

	it('empties the log without changing its size, which the engine remembers', async () => {
		await writeFile(path, lines(5000));
		await writeFile(`${path}.1`, lines(10));
		const { size } = await stat(path);
		const freed = await emptyJsonLog(path);
		expect((await stat(path)).size).toBe(size);
		expect(freed).toBeGreaterThan(size / 2);
		expect(await diskSize(path)).toBeLessThanOrEqual(8192);
		expect(await tail(200)).toEqual([]);
		await appendFile(path, lines(2, 'new'));
		expect(await tail(200)).toEqual(['new1', 'new2']);
	});

	it('answers for a log that was truncated to nothing, or is missing', async () => {
		expect(await tail(200)).toEqual([]);
		await writeFile(path, '');
		expect(await tail(200)).toEqual([]);
		expect(await emptyJsonLog(path)).toBe(0);
	});

	it('joins split lines, keeps the stream and skips what is not a record', () => {
		const text = `cut"}\n${rec('a')}${rec('b\n', 'stderr')}\0\0\0${rec('c\r\n')}`;
		expect(parseJsonLog(text).map((r) => [r.stream, r.line])).toEqual([
			['err', 'ab'],
			['out', 'c']
		]);
	});
});
