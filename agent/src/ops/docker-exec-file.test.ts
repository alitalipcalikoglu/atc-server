import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execEnv, savedWhole } from './docker-exec.ts';

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'dump-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

// regression: a dump counted as taken when its command ended; what was still on its way to
// the disk, and whether it got there, nobody looked at
describe('the output of a command that goes to a file', () => {
	it('is done only when the file holds all of it', async () => {
		const file = join(dir, 'dump.sql');
		const from = new PassThrough();
		let bytes = 0;
		from.on('data', (c: Buffer) => (bytes += c.length));
		const done = savedWhole(from, createWriteStream(file), file, () => bytes);
		let settled = false;
		void done.then(() => (settled = true));
		from.write('a'.repeat(70_000));
		await new Promise((r) => setTimeout(r, 50));
		// the command still writes: nothing is done yet
		expect(settled).toBe(false);
		from.end('end');
		await done;
		expect((await readFile(file)).length).toBe(70_003);
	});

	it('fails when the last write does, however the command ended', async () => {
		const file = join(dir, 'dump.sql');
		const from = new PassThrough();
		// a disk that is full at the end: every write but the last goes through
		let writes = 0;
		const out = new Writable({
			write(_chunk, _enc, cb) {
				cb(++writes >= 2 ? Object.assign(new Error('ENOSPC: no space left'), {}) : null);
			}
		});
		const done = savedWhole(from, out, file, () => 0);
		from.write('one');
		from.end('two');
		await expect(done).rejects.toThrow('ENOSPC');
		// and the command is not left waiting in its write: the source is closed
		expect(from.destroyed).toBe(true);
	});

	it('fails when the file is not as long as what was written to it', async () => {
		const file = join(dir, 'dump.sql');
		const from = new PassThrough();
		const done = savedWhole(from, createWriteStream(file), file, () => 999);
		from.end('short');
		await expect(done).rejects.toThrow('5 bytes are in the file, 999 were written to it');
	});
});

// regression: the passwords of the databases stood in the arguments of `docker exec`, which every
// account of the server reads
describe('the environment of a command in a container', () => {
	it('has its names in the arguments and its values in the environment of the client', () => {
		expect(execEnv(['PGPASSWORD=s3=cret\nx', 'EMPTY='])).toEqual({
			args: ['-e', 'PGPASSWORD', '-e', 'EMPTY'],
			own: { PGPASSWORD: 's3=cret\nx', EMPTY: '' }
		});
	});
	it('leaves what the client reads itself alone', () => {
		expect(execEnv(['HOME=/tmp', 'DOCKER_HOST=tcp://x', 'NAME'])).toEqual({
			args: ['-e', 'HOME=/tmp', '-e', 'DOCKER_HOST=tcp://x', '-e', 'NAME'],
			own: {}
		});
	});
});
