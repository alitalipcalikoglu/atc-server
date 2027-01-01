// Root's work in a folder somebody else may write to goes through open handles (pinned.ts): what a
// name is swapped for meanwhile is refused or left alone, never followed.
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	assertItself,
	chmodTree,
	createIn,
	entryIn,
	held,
	HeldTree,
	makeDirIn,
	openSeen,
	pinBelow,
	pinDir,
	removeIn
} from './pinned.ts';
import { looseWay } from './protected-paths.ts';

let root: string;
const at = (...p: string[]) => join(root, ...p);
const mode = (p: string) => statSync(p).mode & 0o7777;
beforeEach(() => {
	root = tempDir('pinned-');
	// what the app must never reach through root's hands
	mkdirSync(at('system'));
	writeFileSync(at('system', 'shadow'), 'secret', { mode: 0o600 });
	mkdirSync(at('app', 'data'), { recursive: true });
});

describe('a held folder', () => {
	it('stays the place of the work when its name is given to a link meanwhile', async () => {
		const dir = await pinDir(at('app', 'data'));
		try {
			renameSync(at('app', 'data'), at('app', 'moved'));
			symlinkSync(at('system'), at('app', 'data'));
			const file = await createIn(dir, 'new.txt', 0o600);
			await file.writeFile('x');
			await file.close();
			expect(readFileSync(at('app', 'moved', 'new.txt'), 'utf8')).toBe('x');
			expect(existsSync(at('system', 'new.txt'))).toBe(false);
		} finally {
			await dir.close();
		}
	});

	it('reaches one entry by its name and nothing above or below', async () => {
		const dir = await pinDir(at('app'));
		try {
			for (const bad of ['', '.', '..', 'a/b', '../system', 'x\0y'])
				expect(() => held(dir, bad)).toThrow(/not the name of one entry/);
			expect(held(dir, 'data')).toBe(`/proc/self/fd/${dir.fd}/data`);
		} finally {
			await dir.close();
		}
	});

	it('does not write through a link that has the name of the new file', async () => {
		symlinkSync(at('system', 'shadow'), at('app', 'data', 'new.txt'));
		symlinkSync(at('system', 'nothing-yet'), at('app', 'data', 'dangling.txt'));
		const dir = await pinDir(at('app', 'data'));
		try {
			await expect(createIn(dir, 'new.txt', 0o600)).rejects.toMatchObject({ code: 'EEXIST' });
			await expect(createIn(dir, 'dangling.txt', 0o600)).rejects.toMatchObject({ code: 'EEXIST' });
			expect(readFileSync(at('system', 'shadow'), 'utf8')).toBe('secret');
			expect(existsSync(at('system', 'nothing-yet'))).toBe(false);
		} finally {
			await dir.close();
		}
	});

	it('is not opened below a folder that is a link', async () => {
		symlinkSync(at('system'), at('app', 'link'));
		mkdirSync(at('app', 'data', 'deep'));
		expect(await pinBelow(at('app'), 'link')).toBeNull();
		expect(await pinBelow(at('app'), 'data/missing')).toBeNull();
		expect(await pinBelow(at('missing'), 'data')).toBeNull();
		const deep = await pinBelow(at('app'), 'data/deep');
		expect(deep).not.toBeNull();
		await deep!.close();
		// the root itself may be a link the administrator made
		symlinkSync(at('app'), at('apps'));
		const through = await pinBelow(at('apps'), 'data');
		expect(through).not.toBeNull();
		await through!.close();
		await (await pinBelow(at('app'), '.'))!.close();
	});

	it('gives an entry its mode through the entry itself, a link is seen as one', async () => {
		writeFileSync(at('app', 'data', 'file'), 'x', { mode: 0o644 });
		symlinkSync(at('system', 'shadow'), at('app', 'data', 'link'));
		const dir = await pinDir(at('app', 'data'));
		try {
			const file = await entryIn(dir, 'file');
			expect((await file.stat()).isFile()).toBe(true);
			chmodSync(held(file), 0o640);
			await file.close();
			expect(mode(at('app', 'data', 'file'))).toBe(0o640);
			const link = await entryIn(dir, 'link');
			expect((await link.stat()).isSymbolicLink()).toBe(true);
			await link.close();
		} finally {
			await dir.close();
		}
	});
});

describe('a file that was looked at before it is read', () => {
	it('is read only when it is still that file', async () => {
		writeFileSync(at('app', 'data', 'a.txt'), 'mine');
		const seen = lstatSync(at('app', 'data', 'a.txt'));
		const same = await openSeen(at('app', 'data', 'a.txt'), seen);
		expect(await same!.readFile('utf8')).toBe('mine');
		await same!.close();
		// a link in its place is not followed
		// kept under another name: the number of a file that is gone may go to the next one made
		renameSync(at('app', 'data', 'a.txt'), at('app', 'data', 'first.txt'));
		symlinkSync(at('system', 'shadow'), at('app', 'data', 'a.txt'));
		expect(await openSeen(at('app', 'data', 'a.txt'), seen)).toBeNull();
		// nor is another file under the same path: the folder on the way was swapped for a link
		writeFileSync(at('system', 'a.txt'), 'theirs');
		renameSync(at('app', 'data'), at('app', 'moved'));
		symlinkSync(at('system'), at('app', 'data'));
		expect(await openSeen(at('app', 'data', 'a.txt'), seen)).toBeNull();
		expect(await openSeen(at('app', 'data', 'gone.txt'), seen)).toBeNull();
	});
});

// regression: `chmod -R` checked an entry and changed it by name in two steps
describe('the mode of a whole tree', () => {
	it('reaches every file and folder of the tree and nothing outside it', async () => {
		mkdirSync(at('app', 'data', 'deep', 'er'), { recursive: true });
		writeFileSync(at('app', 'data', 'a.txt'), 'x', { mode: 0o600 });
		writeFileSync(at('app', 'data', 'deep', 'er', 'b.txt'), 'x', { mode: 0o600 });
		// a name that is no UTF-8 is still found again
		writeFileSync(
			Buffer.concat([Buffer.from(at('app', 'data', 'deep') + '/'), Buffer.from([0xff, 0xfe])]),
			'x',
			{ mode: 0o600 }
		);
		symlinkSync(at('system', 'shadow'), at('app', 'data', 'link'));
		symlinkSync(at('system'), at('app', 'data', 'deep', 'dirlink'));
		chmodSync(at('app', 'data', 'deep'), 0o2700);
		const r = await chmodTree(at('app', 'data'), 0o750);
		expect(r).toEqual({ changed: 6, failed: 0, firstError: null });
		expect(mode(at('app', 'data'))).toBe(0o750);
		expect(mode(at('app', 'data', 'a.txt'))).toBe(0o750);
		expect(mode(at('app', 'data', 'deep', 'er', 'b.txt'))).toBe(0o750);
		// as `chmod -R 750` does: a folder keeps its set-group-ID bit
		expect(mode(at('app', 'data', 'deep'))).toBe(0o2750);
		// what the links point at is somebody else's
		expect(mode(at('system', 'shadow'))).toBe(0o600);
		expect(mode(at('system'))).not.toBe(0o750);
	});

	it('refuses a link at the top', async () => {
		symlinkSync(at('system'), at('app', 'top'));
		expect(await chmodTree(at('app', 'top'), 0o777)).toBe(false);
		expect(mode(at('system', 'shadow'))).toBe(0o600);
		expect(mode(at('system'))).not.toBe(0o777);
	});

	it('stops when it is cancelled', async () => {
		for (let i = 0; i < 2100; i++) writeFileSync(at('app', 'data', `f${i}`), '');
		const stop = new AbortController();
		stop.abort();
		await expect(chmodTree(at('app', 'data'), 0o750, stop.signal)).rejects.toThrow(/abort/i);
	});
});

describe('the folders of a tree that is being written', () => {
	it('are entered as themselves: one swapped for a link is refused', async () => {
		const into = await pinDir(at('app'));
		const top = await makeDirIn(into, 'copy');
		const tree = new HeldTree(top);
		try {
			expect((await top.stat()).mode & 0o777).toBe(0o700);
			await (await makeDirIn(top, 'a')).close();
			await (await makeDirIn(await tree.folder('a'), 'b')).close();
			expect((await tree.folder('a/b')).fd).not.toBe(top.fd);
			expect((await tree.folder('')).fd).toBe(top.fd);
			// the app swaps a folder of the copy for a link while the copy goes on
			renameSync(at('app', 'copy', 'a'), at('app', 'copy', 'gone'));
			symlinkSync(at('system'), at('app', 'copy', 'a'));
			await expect(tree.folder('a')).rejects.toMatchObject({
				code: expect.stringMatching(/^(ELOOP|ENOTDIR)$/) as string
			});
			expect((await tree.folder('gone/b')).fd).toBeGreaterThan(0);
		} finally {
			await tree.close();
			await top.close();
			await into.close();
		}
	});
});

describe('removing from a held folder', () => {
	it('takes the entry with all in it and follows no link', async () => {
		mkdirSync(at('app', 'data', 'deep'));
		writeFileSync(at('app', 'data', 'deep', 'x'), '');
		symlinkSync(at('system'), at('app', 'data', 'deep', 'link'));
		symlinkSync(at('system'), at('app', 'toplink'));
		const dir = await pinDir(at('app'));
		try {
			await removeIn(dir, 'data');
			await removeIn(dir, 'toplink');
			await removeIn(dir, 'never-there');
			expect(existsSync(at('app', 'data'))).toBe(false);
			expect(lstatSync(at('app'), { throwIfNoEntry: false })).toBeDefined();
			expect(existsSync(at('app', 'toplink'))).toBe(false);
			expect(readFileSync(at('system', 'shadow'), 'utf8')).toBe('secret');
		} finally {
			await dir.close();
		}
	});
});

describe('a way somebody else can change', () => {
	// review: a restore followed a link the owner of its folder could turn to any place
	it('is told from one only root can change', async () => {
		const top = realpathSync(at('app'));
		chmodSync(top, 0o700);
		symlinkSync(realpathSync(at('system')), at('app', 'way'));
		expect(await looseWay(join(top, 'way'))).toBe(false);
		chmodSync(top, 0o777);
		expect(await looseWay(join(top, 'way'))).toBe(true);
		expect(await looseWay(join(top, 'not-there'))).toBe(true);
		chmodSync(top, 0o700);
	});

	// review: in a folder like /tmp the owner of an entry can put a link in its place
	it('counts an entry of somebody else in a folder everybody writes to', async () => {
		const theirs = mkdtempSync('/tmp/atc-loose-');
		try {
			expect(await looseWay(theirs)).toBe(false);
			expect(await looseWay(theirs, -1)).toBe(process.getuid?.() !== 0);
		} finally {
			rmdirSync(theirs);
		}
	});

	it('is refused when a folder on it is a link', async () => {
		const top = realpathSync(at('app'));
		symlinkSync(realpathSync(at('system')), at('app', 'way'));
		const through = await pinDir(join(top, 'way'));
		const itself = await pinDir(top);
		try {
			await expect(assertItself(through, join(top, 'way'))).rejects.toThrow('a link');
			await expect(assertItself(itself, top)).resolves.toBeUndefined();
		} finally {
			await through.close();
			await itself.close();
		}
	});
});
