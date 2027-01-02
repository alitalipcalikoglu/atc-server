import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '#lib/shared/temp-dir-testing.js';

const base = tempDir('rewind-');
vi.mock('../../../src/lib/shared/paths.ts', async (original) => ({
	...(await original()),
	REWIND_DIR: base
}));

const { scanBinlog } = await import('./rewind.ts');
const { getOp } = await import('./registry.ts');

/** A binary log as MySQL writes it: four bytes, then events with a head of 19 bytes each. */
function binlog(events: readonly { at: number; kind: number; body?: number }[]): Buffer {
	const parts = [Buffer.from([0xfe, 0x62, 0x69, 0x6e])];
	for (const { at, kind, body = 10 } of events) {
		const event = Buffer.alloc(19 + body);
		event.writeUInt32LE(at, 0);
		event.writeUInt8(kind, 4);
		event.writeUInt32LE(event.length, 9);
		parts.push(event);
	}
	return Buffer.concat(parts);
}

describe('where a replay of a binary log ends', () => {
	const file = join(base, 'one');

	it('stops before the first transaction that is too late, not inside one', async () => {
		writeFileSync(
			file,
			binlog([
				{ at: 100, kind: 15 },
				{ at: 100, kind: 34 },
				// what belongs to a transaction may be written later than it began
				{ at: 105, kind: 2 },
				{ at: 102, kind: 33 },
				{ at: 110, kind: 34 }
			])
		);
		expect(await scanBinlog(file, 102)).toEqual({ end: 4 + 29 * 4, over: true });
		expect(await scanBinlog(file, 110)).toEqual({ end: 4 + 29 * 5, over: false });
		// regression: a log that was only closed after the last change was waited for
		writeFileSync(
			file,
			binlog([
				{ at: 100, kind: 15 },
				{ at: 100, kind: 35 },
				{ at: 103, kind: 4 }
			])
		);
		expect(await scanBinlog(file, 110)).toEqual({ end: null, over: false });
	});

	it('leaves out an event that is still being written, and reads past a large one', async () => {
		const whole = binlog([
			{ at: 1, kind: 34, body: 3_000_000 },
			{ at: 2, kind: 34 }
		]);
		writeFileSync(file, whole.subarray(0, whole.length - 3));
		expect(await scanBinlog(file, 9)).toEqual({ end: 4 + 3_000_019, over: false });
		writeFileSync(file, 'something else');
		await expect(scanBinlog(file, 9)).rejects.toThrow('is no binary log');
	});

	// regression: the container writes to this folder, and root opened whatever stood there
	it('follows no link and waits for no pipe', { timeout: 5000 }, async () => {
		writeFileSync(file, binlog([{ at: 1, kind: 34 }]));
		symlinkSync(file, join(base, 'link'));
		await expect(scanBinlog(join(base, 'link'), 9)).rejects.toThrow();
		execFileSync('mkfifo', [join(base, 'pipe')]);
		await expect(scanBinlog(join(base, 'pipe'), 9)).rejects.toThrow('not a regular file');
	});

	it('goes through the files in their order and refuses a gap', async () => {
		const folder = join(base, 'shop/log/vol');
		mkdirSync(folder, { recursive: true });
		const put = (n: string, at: number) =>
			writeFileSync(join(folder, `binlog.${n}`), binlog([{ at, kind: 34 }]));
		put('000008', 1);
		put('000009', 10);
		put('000010', 20);
		writeFileSync(join(folder, 'binlog.index'), '');
		const end = (from: string, until: number) =>
			getOp('rewind.binlogEnd')!.handler({ folder, from, until }, {} as never);
		expect(await end('binlog.000009', 15)).toEqual({ file: 'binlog.000009', position: 33 });
		expect(await end('binlog.000009', 99)).toEqual({ file: 'binlog.000010', position: 33 });
		expect(await end('binlog.000009', 5)).toEqual({ file: 'binlog.000009', position: 4 });
		await expect(end('binlog.000007', 99)).rejects.toThrow('not among the logs');
		put('000012', 30);
		await expect(end('binlog.000009', 99)).rejects.toThrow('is missing');
	});
});

describe('the log as another server asks for it', () => {
	const folder = join(base, 'shop/log/pg');
	const name = (n: number) => `00000001000000000000000${n}.gz`;
	const ask = (after: string | null, since = 0) =>
		getOp('rewind.pieces')!.handler({ folder, after, since }, {} as never);

	it('lists what was packed since, in order, and says when a piece is gone', async () => {
		mkdirSync(folder, { recursive: true });
		for (const n of [3, 1, 2]) writeFileSync(join(folder, name(n)), 'x'.repeat(n));
		writeFileSync(join(folder, '00000002.history.gz'), 'h');
		writeFileSync(join(folder, `${name(4)}.part`), 'half');
		// the container writes here: a link would hand out any file of the server
		symlinkSync('/etc/passwd', join(folder, name(5)));
		utimesSync(join(folder, name(1)), 1000, 1000);
		expect(await ask(null, 2000)).toEqual({
			pieces: [
				{ name: name(2), size: 2 },
				{ name: name(3), size: 3 }
			],
			histories: [{ name: '00000002.history.gz', size: 1 }],
			more: false,
			gap: false
		});
		expect(await ask(name(2))).toMatchObject({ pieces: [{ name: name(3), size: 3 }], gap: false });
		expect(await ask(name(3))).toMatchObject({ pieces: [], gap: false });
		expect(await ask(name(7))).toMatchObject({ gap: true });
	});
});
