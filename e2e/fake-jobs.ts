// TEST ONLY: `job.runSteps` of the stand-in for the agent (e2e/fake-agent.ts). Nothing is run: each
// step says what the real one would say, and leaves in the tree of fake-fs.ts what the panel looks for
// afterwards. Which case a test gets, it says in the address of the repository or the name of the app.
import { PM_CACHES_BYTES, repositoryAnswers } from './fake-repos.ts';
import { leave } from './fake-fs.ts';

type Step = { name: string; cmd: string; args?: string[]; cwd?: string };
type Say = (event: string, data: unknown) => void;
/** What a step prints and leaves; null: the command itself is its output. */
type Run = (args: string[], cwd: string) => string[] | { code: number; lines: string[] } | null;

const PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5FAKEKEY caddy@atc-server\n';
/** What the "workers" repository's ecosystem file evaluates to (apps left without a start file). */
const ECOSYSTEM = JSON.stringify([
	{ name: 'web', script: 'server.js' },
	{ name: 'worker', script: 'worker.js', instances: 2, exec_mode: 'cluster' }
]);
/** The package.json every other clone carries: three scripts the Deploy tab can run. */
const PACKAGE = JSON.stringify({
	name: 'fake-app',
	scripts: { start: 'node index.js', build: 'vite build', test: 'vitest run' }
});

/** The folder of the app a release is in. */
const appOf = (cwd: string): string => cwd.split('/releases/')[0];
/** Apps whose `uploads` was moved out of the release; one with "writes" in its name has them there. */
const moved = new Set<string>();
const holdsUploads = (cwd: string): boolean => /writes/.test(cwd) && !moved.has(appOf(cwd));

const RUNS: Partial<Record<string, Run>> = {
	clone(args) {
		const dir = args.at(-1)!;
		leave.dir(dir);
		const from = args.join(' ');
		// the "broken" repository fails after git created the release directory
		if (from.includes('/broken')) {
			leave.file(`${dir}/.git-partial`, 'x'.repeat(2048));
			return { code: 128, lines: ['fatal: repository not found'] };
		}
		if (from.includes('/workers'))
			leave.file(`${dir}/ecosystem.config.cjs`, 'module.exports={apps:[]}');
		else leave.file(`${dir}/package.json`, PACKAGE);
		return null;
	},
	commit: () => ['deadbeef'],
	'ls-remote': () => [`${'a'.repeat(40)}\trefs/heads/main`],
	inspect: () => [ECOSYSTEM],
	// the copies a deploy takes of the SQLite files first: the step prints their names
	'db-copy': () => ['data/app.db'],
	install(_args, cwd) {
		if (cwd.includes('/releases/'))
			leave.file(`${appOf(cwd)}/.npm/_cacache/content`, '', PM_CACHES_BYTES);
		return null;
	},
	'pm-cache'(args, cwd) {
		for (const cache of args.slice(args.indexOf('--') + 1)) leave.nothing(`${cwd}/${cache}`);
		return [];
	},
	// the build of a static site leaves its output (`dist`) beside the sources
	build(_args, cwd) {
		if (cwd) leave.dir(`${cwd}/dist`);
		return null;
	},
	keygen(args) {
		const key = args[args.indexOf('-f') + 1];
		if (key) leave.file(`${key}.pub`, PUBLIC_KEY);
		return null;
	},
	link(args) {
		leave.link(args[2], args[1]);
		return [];
	},
	swap(args) {
		leave.renameLink(args[1], args[2]);
		return [];
	},
	/** The folder an image is made of: it has a Dockerfile. */
	look: () => ['F Dockerfile'],
	probe: (args) => repositoryAnswers(args[3], args[5]),
	writes: (_args, cwd) =>
		holdsUploads(cwd) ? ['a.png', 'b.png', 'c.png'].map((f) => `./uploads/${f}`) : [],
	unmoved: (args, cwd) =>
		holdsUploads(cwd) && args.slice(3).includes('uploads') ? ['kept:uploads'] : [],
	shared(args) {
		const [, dir] = /^dir='?([^';]+)'?;/m.exec(args[1]) ?? [];
		if (dir && args[1].includes('mode=live')) moved.add(dir);
		return ['fake: kept paths linked'];
	}
};

export function runSteps(p: Record<string, unknown>, say: Say) {
	const steps = p.steps as Step[];
	const done: { name: string; code: number | null; ms: number; status: string }[] = [];
	for (const [i, { name, cmd, args = [], cwd }] of steps.entries()) {
		say('progress', { step: name, status: 'running' });
		const run = RUNS[name];
		const where = cwd ?? (typeof p.cwd === 'string' ? p.cwd : '');
		const said = run?.(args, where) ?? [`fake: ${cmd} ${args.join(' ')}`];
		const { code, lines } = Array.isArray(said) ? { code: 0, lines: said } : said;
		for (const line of lines) say('log', { step: name, stream: 'out', line });
		const status = code ? 'failed' : 'ok';
		say('progress', { step: name, status, code, ms: 5 });
		done.push({ name, code, ms: 5, status });
		if (code) {
			for (const { name } of steps.slice(i + 1))
				done.push({ name, code: null, ms: 0, status: 'skipped' });
			return { ok: false, steps: done };
		}
	}
	return { ok: true, steps: done };
}
