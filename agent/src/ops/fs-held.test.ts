// regression: in a folder an app may write to, root saved files, changed modes and copied by
// path. A link put in between two of its steps took the chown, the chmod or the read to a file of
// the system. These run the operations with that step in between.
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// the recursive half of a mode change is a worker process of its own; here it runs in the test's
vi.mock('../worker-rpc.ts', () => ({
	runInWorker: async (op: string, params: unknown) =>
		(await import('./op-call.ts')).callOp(op as 'fs.chmodTree', params as never)
}));

import './fs.ts';
import { writeChecked } from './fs-write.ts';
import { callOp } from './op-call.ts';
import { transfer } from './transfer.ts';

let root: string;
const at = (...p: string[]) => join(root, ...p);
const mode = (p: string) => statSync(p).mode & 0o7777;
beforeEach(() => {
	root = tempDir('fs-held-');
	mkdirSync(at('system'));
	writeFileSync(at('system', 'shadow'), 'secret', { mode: 0o600 });
	mkdirSync(at('app', 'conf'), { recursive: true });
	writeFileSync(at('app', 'conf', 'app.ini'), 'old', { mode: 0o640 });
});

describe('saving a file in a folder somebody else may write to', () => {
	// regression: a container put a link in place of a folder the panel writes its settings to
	it('refuses a link on the way when it is told whose folder it is', async () => {
		symlinkSync(at('system'), at('app', 'over'));
		const write = (path: string) =>
			callOp('fs.write', {
				...{ path, content: 'x', encoding: 'utf8', createOnly: false, below: at('app') }
			});
		await expect(write(at('app', 'over', 'new.conf'))).rejects.toMatchObject({
			code: 'forbidden'
		});
		expect(existsSync(at('system', 'new.conf'))).toBe(false);
		await expect(write(at('app', 'conf', 'new.conf'))).resolves.toMatchObject({ ok: true });
	});

	it('keeps the content, the mode and the place when nothing is in the way', async () => {
		const r = await writeChecked(at('app', 'conf', 'app.ini'), Buffer.from('new'), {
			createOnly: false
		});
		expect(readFileSync(at('app', 'conf', 'app.ini'), 'utf8')).toBe('new');
		expect(mode(at('app', 'conf', 'app.ini'))).toBe(0o640);
		expect(r.size).toBe(3);
		expect(readdirNames(at('app', 'conf'))).toEqual(['app.ini']);
	});

	it('does not take a link put in place of the new file for it', async () => {
		const save = writeChecked(
			at('app', 'conf', 'app.ini'),
			Buffer.from('new'),
			{ createOnly: false },
			// the app: between root's write and its chown
			(tmp) => {
				rmSync(tmp);
				symlinkSync(at('system', 'shadow'), tmp);
			}
		);
		await expect(save).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(at('system', 'shadow'), 'utf8')).toBe('secret');
		expect(mode(at('system', 'shadow'))).toBe(0o600);
		// nothing was put in the place of the file, and nothing of the save is left
		expect(readFileSync(at('app', 'conf', 'app.ini'), 'utf8')).toBe('old');
		expect(lstatSync(at('app', 'conf', 'app.ini')).isFile()).toBe(true);
		expect(readdirNames(at('app', 'conf'))).toEqual(['app.ini']);
	});

	it('writes into the folder it found, whatever its name leads to a moment later', async () => {
		await writeChecked(
			at('app', 'conf', 'app.ini'),
			Buffer.from('new'),
			{ createOnly: false },
			() => {
				renameSync(at('app', 'conf'), at('app', 'moved'));
				symlinkSync(at('system'), at('app', 'conf'));
			}
		);
		expect(readFileSync(at('app', 'moved', 'app.ini'), 'utf8')).toBe('new');
		expect(readdirNames(at('system'))).toEqual(['shadow']);
	});

	it('still refuses what is no regular file and a name that is taken', async () => {
		symlinkSync(at('system', 'shadow'), at('app', 'conf', 'link'));
		await expect(
			writeChecked(at('app', 'conf', 'link'), Buffer.from('x'), { createOnly: false })
		).rejects.toMatchObject({ code: 'bad_request' });
		await expect(
			writeChecked(at('app', 'conf', 'app.ini'), Buffer.from('x'), { createOnly: true })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(at('system', 'shadow'), 'utf8')).toBe('secret');
	});
});

describe('the mode of a whole folder', () => {
	it('is given through the worker to the tree and to nothing a link in it points at', async () => {
		mkdirSync(at('app', 'conf', 'deep'));
		writeFileSync(at('app', 'conf', 'deep', 'x'), '', { mode: 0o600 });
		symlinkSync(at('system', 'shadow'), at('app', 'conf', 'link'));
		symlinkSync(at('system'), at('app', 'conf', 'deep', 'dirlink'));
		await callOp('fs.chmod', { path: at('app', 'conf'), mode: 0o755, recursive: true });
		expect(mode(at('app', 'conf', 'deep', 'x'))).toBe(0o755);
		expect(mode(at('app', 'conf', 'app.ini'))).toBe(0o755);
		expect(mode(at('system', 'shadow'))).toBe(0o600);
		// the link at the top is refused by the worker too: the check before it is not the last word
		symlinkSync(at('system'), at('app', 'toplink'));
		await expect(
			callOp('fs.chmodTree', { path: at('app', 'toplink'), mode: 0o777 })
		).rejects.toMatchObject({ code: 'bad_request' });
		expect(mode(at('system', 'shadow'))).toBe(0o600);
	});

	it('says how many entries kept their mode', async () => {
		if (process.getuid?.() === 0) return;
		// not ours to change: a file of root in a tree of ours cannot be made here, so the tree is a
		// folder we may read and not change
		await expect(callOp('fs.chmodTree', { path: '/etc/ssl', mode: 0o755 })).rejects.toMatchObject({
			code: 'exec_failed',
			message: expect.stringMatching(/entries kept their mode/) as string
		});
	});
});

describe('copying in a folder somebody else may write to', () => {
	beforeEach(() => {
		mkdirSync(at('app', 'src'));
		writeFileSync(at('app', 'src', 'a.txt'), 'mine', { mode: 0o644 });
		writeFileSync(at('app', 'src', 'run.sh'), 'x', { mode: 0o750 });
	});

	it('does not read a file of the system that a link was pointed at meanwhile', async () => {
		let swapped = false;
		const copy = transfer(at('app', 'src'), at('app', 'copy'), false, {
			between: (src) => {
				if (swapped) return;
				swapped = true;
				rmSync(src);
				symlinkSync(at('system', 'shadow'), src);
			}
		});
		await expect(copy).rejects.toMatchObject({ code: 'conflict' });
		// what was written until then is gone, and the secret was never in it
		expect(existsSync(at('app', 'copy'))).toBe(false);
	});

	it('does not read another file through a folder swapped for a link', async () => {
		mkdirSync(at('app', 'src', 'sub'));
		writeFileSync(at('app', 'src', 'sub', 'shadow'), 'harmless');
		const copy = transfer(at('app', 'src', 'sub'), at('app', 'copy'), false, {
			between: () => {
				renameSync(at('app', 'src', 'sub'), at('app', 'src', 'moved'));
				symlinkSync(at('system'), at('app', 'src', 'sub'));
			}
		});
		await expect(copy).rejects.toMatchObject({ code: 'conflict' });
		expect(existsSync(at('app', 'copy'))).toBe(false);
	});

	it('gives a copy its mode itself, not what a link put under its name points at', async () => {
		const copied: string[] = [];
		await transfer(at('app', 'src'), at('app', 'copy'), false, {
			between: (src) => {
				// the file copied before this one: the app swaps the copy of it for a link
				const done = copied.at(-1);
				copied.push(src.slice(at('app', 'src').length + 1));
				if (!done) return;
				rmSync(at('app', 'copy', done));
				symlinkSync(at('system', 'shadow'), at('app', 'copy', done));
			}
		});
		expect(copied).toHaveLength(2);
		expect(mode(at('system', 'shadow'))).toBe(0o600);
		expect(readFileSync(at('system', 'shadow'), 'utf8')).toBe('secret');
		// the one copied last is a file with the mode of its source
		const last = copied[1]!;
		expect(mode(at('app', 'copy', last))).toBe(mode(at('app', 'src', last)));
	});

	it('writes into the folder it found and removes the source it found', async () => {
		mkdirSync(at('disk'));
		writeFileSync(at('system', 'src'), 'not the source');
		await transfer(at('app', 'src'), at('disk', 'moved'), true, {
			forceCopy: true,
			between: () => {
				if (existsSync(at('app2'))) return;
				// both folders get another meaning while the copy runs
				renameSync(at('app'), at('app2'));
				symlinkSync(at('system'), at('app'));
				renameSync(at('disk'), at('disk2'));
				symlinkSync(at('system'), at('disk'));
			}
		}).catch((e: unknown) => e);
		// nothing of the system was removed or written
		expect(readFileSync(at('system', 'src'), 'utf8')).toBe('not the source');
		expect(readdirNames(at('system'))).toEqual(['shadow', 'src']);
	});

	it('keeps modes, owners and times of a tree as before', async () => {
		mkdirSync(at('app', 'src', 'deep'));
		writeFileSync(at('app', 'src', 'deep', 'b'), 'b');
		chmodSync(at('app', 'src', 'deep'), 0o2750);
		symlinkSync('a.txt', at('app', 'src', 'link'));
		const r = await transfer(at('app', 'src'), at('app', 'copy'), false);
		expect(r).toEqual({ bytes: 6, files: 3 });
		expect(mode(at('app', 'copy', 'run.sh'))).toBe(0o750);
		expect(mode(at('app', 'copy', 'deep'))).toBe(0o2750);
		expect(lstatSync(at('app', 'copy', 'link')).isSymbolicLink()).toBe(true);
		// to the microsecond, not rounded to the next millisecond
		expect(
			Math.abs(
				statSync(at('app', 'copy', 'deep')).mtimeMs - statSync(at('app', 'src', 'deep')).mtimeMs
			)
		).toBeLessThan(0.01);
	});
});

function readdirNames(dir: string): string[] {
	return readdirSync(dir).sort();
}

// regression: an app put a link in the place of its `releases`; "delete the unknown folders" then
// deleted the releases of another app
describe('deleting below a folder', () => {
	it('goes through no link on the way', async () => {
		mkdirSync(at('other', 'releases', 'one'), { recursive: true });
		symlinkSync(at('other', 'releases'), at('app', 'releases'));
		const gone = (path: string) =>
			callOp('fs.delete', { paths: [path], recursive: true, below: at('app') });
		await expect(gone(at('app', 'releases', 'one'))).rejects.toMatchObject({ code: 'forbidden' });
		expect(existsSync(at('other', 'releases', 'one'))).toBe(true);
		await expect(gone(at('other', 'releases', 'one'))).rejects.toMatchObject({
			code: 'forbidden'
		});
		await expect(gone(at('app', 'none', 'one'))).rejects.toMatchObject({ code: 'not_found' });
		await gone(at('app', 'conf'));
		expect(existsSync(at('app', 'conf'))).toBe(false);
	});
});
