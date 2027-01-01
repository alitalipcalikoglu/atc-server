import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ops } from '#lib/shared/agent/ops.js';
import { pruneStep } from '#lib/server/apps/deploy-steps.js';
import { sharedSteps, unmovedIn, unmovedStep, type SharedMode } from './shared-paths.js';

// The scripts themselves, run by bash on real folders: what they must never do is remove what an
// app wrote.

let top: string;
/** The app's folder. */
let dir: string;
const rel = (name: string) => join(dir, 'releases', name);
function file(path: string, content = 'x'): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}
/** A link as the shared step makes it: absolute, to the path's place under shared/. */
function kept(release: string, path: string): void {
	mkdirSync(dirname(join(rel(release), path)), { recursive: true });
	symlinkSync(join(dir, 'shared', path), join(rel(release), path));
}
type Run = { code: number; out: string };
function bash(step: { cmd: string; args: string[] }, cwd = dir): Run {
	try {
		return {
			code: 0,
			out: execFileSync(step.cmd, step.args, { cwd, encoding: 'utf8', stdio: 'pipe' })
		};
	} catch (e) {
		const err = e as { status: number; stdout: string; stderr: string };
		return { code: err.status, out: err.stdout + err.stderr };
	}
}
function run(release: string, paths: string[], mode: SharedMode, live?: string): Run {
	mkdirSync(rel(release), { recursive: true });
	const [step] = sharedSteps(dir, rel(release), paths, {
		mode,
		release,
		live: live ? rel(live) : null
	});
	return bash(step);
}
const isLink = (path: string) => lstatSync(path).isSymbolicLink();
const read = (path: string) => readFileSync(path, 'utf8');
/** Every file under a folder; links are not followed and end in "@". */
function tree(base: string, at = ''): string[] {
	if (!existsSync(join(base, at))) return [];
	return readdirSync(join(base, at), { withFileTypes: true })
		.flatMap((e) =>
			e.isDirectory()
				? tree(base, join(at, e.name))
				: [join(at, e.name) + (e.isSymbolicLink() ? '@' : '')]
		)
		.sort();
}

beforeEach(() => {
	top = tempDir('atc-shared-');
	dir = join(top, 'app');
	mkdirSync(join(dir, 'shared'), { recursive: true });
});

describe('a release that was just fetched', () => {
	it('seeds a path nobody has yet from the repository, or with an empty folder', () => {
		file(join(rel('r1'), 'uploads/seed.txt'), 'from the repository');
		expect(run('r1', ['uploads', 'cache', 'data/app.db'], 'fresh').code).toBe(0);
		expect(read(join(dir, 'shared/uploads/seed.txt'))).toBe('from the repository');
		expect(readdirSync(join(dir, 'shared/cache'))).toEqual([]);
		// a database is left for the app to create through the link
		expect(existsSync(join(dir, 'shared/data/app.db'))).toBe(false);
		for (const p of ['uploads', 'cache', 'data/app.db']) {
			expect(isLink(join(rel('r1'), p)), p).toBe(true);
			expect(readlinkSync(join(rel('r1'), p))).toBe(join(dir, 'shared', p));
		}
	});

	it("drops the repository's copy when the path is kept already, and sets nothing aside", () => {
		file(join(dir, 'shared/uploads/photo.jpg'), 'kept');
		file(join(rel('r2'), 'uploads/.gitkeep'), '');
		file(join(rel('r2'), 'uploads/seed.txt'), 'from the repository');
		expect(run('r2', ['uploads'], 'fresh').code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual(['uploads/photo.jpg']);
		expect(read(join(rel('r2'), 'uploads/photo.jpg'))).toBe('kept');
		// a second run changes nothing
		expect(run('r2', ['uploads'], 'fresh').code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual(['uploads/photo.jpg']);
	});

	// regression: a path named in the settings while the running release held the app's files;
	// the deploy seeded shared/ from the repository and the files stayed behind in a release that
	// is pruned later (and going back to it removed them at once)
	it('is refused while the running release holds files of its own at a kept path', () => {
		file(join(rel('r1'), 'uploads/photo.jpg'), 'written by the app');
		file(join(rel('r2'), 'uploads/.gitkeep'), '');
		file(join(rel('r2'), 'cache/seed.txt'), 'from the repository');
		const before = tree(dir);
		const r = run('r2', ['cache', 'uploads'], 'fresh', 'r1');
		expect(r.code).toBe(3);
		expect(r.out).toContain('!! uploads: the running release holds files of its own here');
		expect(r.out).toContain('make these paths persistent on the overview of the app first');
		expect(r.out).not.toContain('!! cache:');
		// nothing was changed, the path before it on the list included
		expect(tree(dir)).toEqual(before);
		expect(r.out.split('\n').map(unmovedIn).filter(Boolean)).toEqual(['uploads']);
	});

	// an app that saves by writing a new file over the old name puts a real file where the link was:
	// the kept copy is then no longer what it uses
	it('is refused when the app put a file of its own in the place of the link', () => {
		file(join(dir, 'shared/data/db.json'), 'as of the last deploy');
		file(join(rel('r1'), 'data/db.json'), 'what the app saved since');
		const r = run('r2', ['data/db.json'], 'fresh', 'r1');
		expect(r.code).toBe(3);
		expect(read(join(dir, 'shared/data/db.json'))).toBe('as of the last deploy');
		expect(read(join(rel('r1'), 'data/db.json'))).toBe('what the app saved since');
	});

	it('is not refused for a path the running release holds nothing of its own for', () => {
		// a link to the kept copy, with new files behind it
		file(join(dir, 'shared/uploads/photo.jpg'), 'kept');
		kept('r1', 'uploads');
		// folders, what a repository leaves in an empty one, and links to what is kept already
		file(join(rel('r1'), 'media/.gitkeep'), '');
		mkdirSync(join(rel('r1'), 'media/2026/12'), { recursive: true });
		file(join(dir, 'shared/media/thumbs/a.jpg'), 'kept');
		kept('r1', 'media/thumbs');
		const r = run('r2', ['uploads', 'media', 'never-there'], 'fresh', 'r1');
		expect(r.out).not.toContain('!!');
		expect(r.code).toBe(0);
		expect(read(join(rel('r2'), 'uploads/photo.jpg'))).toBe('kept');
		expect(read(join(rel('r2'), 'media/thumbs/a.jpg'))).toBe('kept');
	});

	it('is the first release: nothing runs, nothing to leave behind', () => {
		file(join(rel('r1'), 'uploads/seed.txt'));
		expect(run('r1', ['uploads'], 'fresh').code).toBe(0);
	});
});

describe('an earlier release that is started again', () => {
	// regression: going back removed the real folder of the old release whenever shared/ had
	// the path, and with it everything the app had written before the path was kept
	it('brings back what it held when shared/ has nothing of its own', () => {
		file(join(rel('r1'), 'uploads/photo.jpg'), 'written by the app');
		// as the deploy of the next release left it: seeded from the repository
		file(join(dir, 'shared/uploads/.gitkeep'), '');
		const r = run('r1', ['uploads'], 'back');
		expect(r.code).toBe(0);
		expect(r.out).toContain('uploads: what this release held is the kept copy now');
		expect(read(join(dir, 'shared/uploads/photo.jpg'))).toBe('written by the app');
		expect(isLink(join(rel('r1'), 'uploads'))).toBe(true);
		expect(existsSync(join(dir, 'shared/.replaced'))).toBe(false);
	});

	it('sets its own copy aside when shared/ has files too, and removes neither', () => {
		file(join(rel('r1'), 'uploads/old.jpg'), 'before the path was kept');
		file(join(dir, 'shared/uploads/new.jpg'), 'kept');
		const r = run('r1', ['uploads'], 'back');
		expect(r.code).toBe(0);
		expect(r.out).toContain(
			'!! uploads: two copies; the one that gave way is kept as shared/.replaced/r1/uploads'
		);
		expect(tree(join(dir, 'shared'))).toEqual(['.replaced/r1/uploads/old.jpg', 'uploads/new.jpg']);
		expect(read(join(rel('r1'), 'uploads/new.jpg'))).toBe('kept');
		// set aside once more under the same name: the first copy is not overwritten
		rmSync(join(rel('r1'), 'uploads'));
		file(join(rel('r1'), 'uploads/older.jpg'), 'again');
		expect(run('r1', ['uploads'], 'back').code).toBe(0);
		expect(tree(join(dir, 'shared/.replaced'))).toEqual([
			'r1/uploads.1/older.jpg',
			'r1/uploads/old.jpg'
		]);
	});

	it('leaves no clutter for a folder that holds only what the repository put there', () => {
		file(join(rel('r1'), 'uploads/.gitkeep'), '');
		file(join(dir, 'shared/uploads/new.jpg'), 'kept');
		expect(run('r1', ['uploads', 'cache'], 'back').code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual(['uploads/new.jpg']);
		expect(isLink(join(rel('r1'), 'uploads'))).toBe(true);
		expect(readdirSync(join(dir, 'shared/cache'))).toEqual([]);
	});

	it('is never refused: it says what the release that is left still holds', () => {
		file(join(rel('r2'), 'uploads/latest.jpg'), 'written by the app');
		file(join(dir, 'shared/uploads/kept.jpg'), 'kept');
		kept('r1', 'uploads');
		const r = run('r1', ['uploads'], 'back', 'r2');
		expect(r.code).toBe(0);
		expect(r.out).toContain(
			'!! uploads: the release that is left holds files of its own here; they stay in it'
		);
		expect(read(join(rel('r2'), 'uploads/latest.jpg'))).toBe('written by the app');
	});
});

describe('making a path of the running release persistent', () => {
	it('keeps what the app uses now and sets an older kept copy aside', () => {
		file(join(rel('r1'), 'uploads/now.jpg'), 'what the app uses');
		file(join(dir, 'shared/uploads/stale.jpg'), 'from an earlier time');
		const r = run('r1', ['uploads'], 'live');
		expect(r.code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual([
			'.replaced/r1/uploads/stale.jpg',
			'uploads/now.jpg'
		]);
		expect(read(join(rel('r1'), 'uploads/now.jpg'))).toBe('what the app uses');
	});

	it('moves a database with the files SQLite keeps beside it', () => {
		for (const name of ['app.db', 'app.db-wal', 'app.db-shm'])
			file(join(rel('r1'), 'data', name), name);
		file(join(rel('r1'), 'data/other.txt'), 'stays');
		expect(run('r1', ['data/app.db'], 'live').code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual([
			'data/app.db',
			'data/app.db-shm',
			'data/app.db-wal'
		]);
		expect(tree(rel('r1'))).toEqual(['data/app.db@', 'data/other.txt']);
		expect(read(join(rel('r1'), 'data/app.db'))).toBe('app.db');
	});

	it('links a path the release does not have yet, and is safe to run twice', () => {
		expect(run('r1', ['uploads'], 'live').code).toBe(0);
		file(join(dir, 'shared/uploads/a.jpg'), 'written through the link');
		expect(run('r1', ['uploads'], 'live').code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual(['uploads/a.jpg']);
		expect(isLink(join(rel('r1'), 'uploads'))).toBe(true);
	});

	// a folder whose sub-folder was kept first: the sub-folder's files are under the very place the
	// folder moves to, and the link to them must not end up pointing at itself
	it('takes in a sub-folder that was kept before the folder it is in', () => {
		file(join(dir, 'shared/uploads/2026/a.jpg'), 'kept before');
		kept('r1', 'uploads/2026');
		file(join(rel('r1'), 'uploads/new.jpg'), 'written into the folder itself');
		const r = run('r1', ['uploads'], 'live');
		expect(r.code).toBe(0);
		expect(tree(join(dir, 'shared'))).toEqual(['uploads/2026/a.jpg', 'uploads/new.jpg']);
		expect(tree(rel('r1'))).toEqual(['uploads@']);
		expect(read(join(rel('r1'), 'uploads/2026/a.jpg'))).toBe('kept before');
	});
});

describe('paths the step leaves alone', () => {
	// found while fixing the above: with a folder and a path inside it both on the list, the
	// second was removed through the link the first had just made, kept files and all
	it('does not remove through a link: a path inside a kept folder is kept with it', () => {
		file(join(dir, 'shared/uploads/2026/a.jpg'), 'kept');
		file(join(rel('r2'), 'uploads/.gitkeep'), '');
		const r = run('r2', ['uploads', 'uploads/2026'], 'fresh');
		expect(r.code).toBe(0);
		expect(r.out).toContain('uploads/2026: kept with the folder it is in');
		expect(tree(join(dir, 'shared'))).toEqual(['uploads/2026/a.jpg']);
		expect(read(join(rel('r2'), 'uploads/2026/a.jpg'))).toBe('kept');
		for (const mode of ['back', 'live'] as const) {
			expect(run('r2', ['uploads', 'uploads/2026'], mode).code).toBe(0);
			expect(tree(join(dir, 'shared'))).toEqual(['uploads/2026/a.jpg']);
		}
	});

	it('does not follow a link of the repository out of the release', () => {
		file(join(top, 'elsewhere/keep.txt'), 'not the app’s');
		mkdirSync(rel('r1'), { recursive: true });
		symlinkSync(join(top, 'elsewhere'), join(rel('r1'), 'data'));
		const r = run('r1', ['data/sub/files', 'data/keep.txt'], 'fresh');
		expect(r.code).toBe(0);
		expect(r.out).toContain('!! data/sub/files: the folder it is in leads out of the release');
		expect(tree(join(top, 'elsewhere'))).toEqual(['keep.txt']);
		expect(tree(join(dir, 'shared'))).toEqual([]);
	});

	it('leaves the names the panel keeps under shared/ to the panel', () => {
		file(join(dir, 'shared/.ssh/deploy_key'), 'secret');
		file(join(rel('r1'), '.ssh/config'), 'of the repository');
		const r = run('r1', ['.ssh', '.replaced/x', '.before-deploy'], 'live');
		expect(r.code).toBe(0);
		expect(r.out).toContain('!! .ssh: a name the panel keeps for itself under shared/');
		expect(tree(join(dir, 'shared'))).toEqual(['.ssh/deploy_key']);
		expect(tree(rel('r1'))).toEqual(['.ssh/config']);
	});

	it('takes names with spaces and quotes as they are', () => {
		file(join(rel("r'1"), "my files/it's.txt"), 'x');
		expect(run("r'1", ['my files'], 'fresh').code).toBe(0);
		expect(read(join(dir, "shared/my files/it's.txt"))).toBe('x');
	});

	it('does nothing without paths', () => {
		expect(sharedSteps(dir, rel('r1'), [], { mode: 'fresh', release: 'r1' })).toEqual([]);
	});
});

describe('unmovedStep', () => {
	it('names the kept paths the release holds files of its own for', () => {
		file(join(rel('r1'), 'uploads/photo.jpg'));
		file(join(rel('r1'), 'data/app.db'));
		file(join(rel('r1'), 'empty/.gitkeep'), '');
		file(join(dir, 'shared/linked/a.jpg'));
		kept('r1', 'linked');
		file(join(dir, 'shared/outer/inner/a.jpg'));
		kept('r1', 'outer');
		const asked = ['uploads', 'data/app.db', 'empty', 'linked', 'outer/inner', 'missing', '.ssh'];
		const r = bash(unmovedStep(dir, asked), rel('r1'));
		expect(r.code).toBe(0);
		expect(r.out.trim().split('\n')).toEqual(['kept:uploads', 'kept:data/app.db']);
	});
});

describe('pruneStep', () => {
	const names = ['20261201-000000', '20261202-000000', '20261203-000000', '20261204-000000'];
	const prune = (failed: string[] = [], roots = ['']) =>
		bash(pruneStep(2, failed, { paths: ['uploads', 'data/app.db'], roots }));

	// what an old release still held of a kept path went with the release
	it('hands over what a release still holds of a kept path before the release goes', () => {
		for (const n of names) file(join(rel(n), 'index.js'));
		// written before the path was kept
		file(join(rel(names[0]), 'uploads/old.jpg'), 'from before');
		file(join(rel(names[0]), 'data/app.db'), 'db');
		file(join(rel(names[0]), 'data/app.db-wal'), 'wal');
		// nothing of its own: a link, and what the repository left
		kept(names[1], 'uploads');
		file(join(rel(names[1]), 'data/.gitkeep'), '');
		// stays: among the newest two
		file(join(rel(names[2]), 'uploads/recent.jpg'), 'stays where it is');
		file(join(dir, 'shared/uploads/kept.jpg'), 'kept');
		const r = prune();
		expect(r.code).toBe(0);
		expect(readdirSync(join(dir, 'releases')).sort()).toEqual(names.slice(2));
		expect(r.out).toContain(
			`!! uploads: ${names[0]} held files of its own; they are kept as shared/.replaced/${names[0]}/uploads`
		);
		expect(tree(join(dir, 'shared'))).toEqual([
			`.replaced/${names[0]}/data/app.db`,
			`.replaced/${names[0]}/data/app.db-wal`,
			`.replaced/${names[0]}/uploads/old.jpg`,
			'uploads/kept.jpg'
		]);
		expect(read(join(rel(names[2]), 'uploads/recent.jpg'))).toBe('stays where it is');
	});

	// regression: the order of the names alone decided: after going back to the oldest
	// release the next deploy removed it, the last good one; with the clock set back, the live one
	it('never removes the live release nor the one it replaced, whatever their names', () => {
		for (const n of names) file(join(rel(n), 'index.js'));
		// went back to the oldest, then a deploy whose name sorts first (the clock was set back)
		const early = '20261130-000000';
		file(join(rel(early), 'index.js'));
		for (const kept of [undefined, { paths: ['uploads'], roots: [''] }]) {
			const r = bash(pruneStep(2, [], kept, [rel(early), `${rel(names[0])}/`, null]));
			expect(r.code).toBe(0);
			expect(readdirSync(join(dir, 'releases')).sort()).toEqual([
				early,
				names[0],
				names[2],
				names[3]
			]);
		}
	});

	it('looks in every folder the app has lived in, and removes what failed deploys left', () => {
		for (const n of names) file(join(rel(n), 'index.js'));
		file(join(rel(names[0]), 'apps/web/uploads/old.jpg'), 'from before');
		file(join(rel(names[3]), 'uploads/never-ran.jpg'), 'of a failed deploy');
		expect(prune([names[3]], ['', 'apps/web']).code).toBe(0);
		expect(readdirSync(join(dir, 'releases')).sort()).toEqual(names.slice(1, 3));
		expect(tree(join(dir, 'shared'))).toEqual([`.replaced/${names[0]}/uploads/old.jpg`]);
	});

	it('removes plainly when the app keeps no path', () => {
		for (const n of names) file(join(rel(n), 'uploads/a.jpg'));
		expect(bash(pruneStep(2, [], { paths: [], roots: [''] })).code).toBe(0);
		expect(bash(pruneStep(2)).code).toBe(0);
		expect(readdirSync(join(dir, 'releases')).sort()).toEqual(names.slice(2));
		expect(tree(join(dir, 'shared'))).toEqual([]);
	});
});

// regression: every kept path stood in the script twice, and fifty long ones made it longer than
// the agent takes: the app could not be deployed any more
it('takes as many kept paths as the form does, each as long as it may be', () => {
	const paths = Array.from({ length: 50 }, (_, i) => `${i}-`.padEnd(200, 'x'));
	const steps = sharedSteps(dir, rel('a'), paths, { mode: 'fresh', release: 'a' });
	const job = { lockKey: 'a', user: 'app-a', cwd: dir, steps };
	expect(ops['job.runSteps'].params.safeParse(job).error?.issues ?? []).toEqual([]);
	expect(run('a', paths, 'fresh').code).toBe(0);
	expect(paths.every((p) => isLink(join(rel('a'), p)))).toBe(true);
});
