// An app built from a Dockerfile, on the real engine and the real agent: the image is built, its
// container answers, a version that exits and one that never answers give their place back to the
// one before, an earlier version comes back without a build, the data of a kept folder outlives all
// of it, and nothing is left once the app is removed.
// Only the fetch of the repository is played here (the others cover it). Everything it makes
// carries the `atc-real-test-` prefix and is removed at the end, also on failure.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docker, needs, quietly, type State } from './lib.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/agent/client.js')>();
	const { checkoutAgent } = await import('./lib.js');
	return { ...actual, agent: await checkoutAgent() };
});
/** The files of the next "commit". */
const repo = vi.hoisted((): { files: Record<string, string> } => ({ files: {} }));
vi.mock('#lib/server/apps/deploy-release.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/apps/deploy-release.js')>()),
	fetchGit: (
		_source: unknown,
		_from: unknown,
		dir: string,
		_work: unknown,
		onCommit: (c: string) => void
	) => {
		mkdirSync(dir, { recursive: true });
		for (const [name, text] of Object.entries(repo.files)) {
			mkdirSync(dirname(join(dir, name)), { recursive: true });
			writeFileSync(join(dir, name), text);
		}
		onCommit('a'.repeat(40));
		return Promise.resolve();
	}
}));
vi.mock('#lib/server/sites/container-sites.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/sites/container-sites.js')>()),
	followContainers: () => Promise.resolve()
}));

import { agent } from '#lib/server/agent/client.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { deleteStack, getStack, stackJob } from '#lib/server/docker/stacks.js';
import {
	getImageApp,
	type BuildNotes,
	imageHome,
	insertImageApp,
	imageIn,
	notesIn,
	saveSettings,
	settingsSchema
} from '#lib/server/images/image-apps.js';
import { registerImages, runImageDeploy } from '#lib/server/images/image-deploy.js';
import { recoverImage } from '#lib/server/images/image-back.js';
import { deploy } from '#lib/server/db/schema.js';
import { contentHere, keptImages, sealFiles } from '#lib/server/images/image-releases.js';
import { imageToSave, loadSaved, SAVED_IMAGE } from '#lib/server/images/image-saved.js';
import { follow } from '#lib/server/platform/jobs.js';
import { IMAGE_TAG } from '#lib/backups.js';

const ready = process.getuid?.() === 0 && existsSync('/var/run/docker.sock');
needs(ready, 'image-app.real: skipped, it needs root and Docker');

const NAME = `atc-real-test-${randomBytes(3).toString('hex')}`;
const kit =
	existsSync('/usr/libexec/docker/cli-plugins/docker-buildx') ||
	existsSync('/usr/lib/docker/cli-plugins/docker-buildx');
const lines: string[] = [];
const source = { kind: 'git', url: 'https://git.test/a/b.git', branch: 'main' } as const;
const settings = (healthPath: string) =>
	settingsSchema.parse({ port: 8080, volumes: ['/data'], env: { WORD: 'a$b' }, healthPath });
/** A web server that answers with its version, and the word it was given. */
const app = (version: string, command = 'exec httpd -f -p $PORT -h /www') => ({
	Dockerfile: `FROM busybox:1.36
COPY version /www/version
RUN cat /www/version
CMD ["sh","-c","printf %s \\"$WORD\\" > /www/word; ${command}"]
`,
	version
});
const container = `${NAME}-${NAME}-1`;
const answer = (path: string) =>
	docker('exec', container, 'wget', '-qO-', `http://127.0.0.1:8080/${path}`);
const deployNow = (over: object = {}, healthMs = 30_000) =>
	runImageDeploy(
		NAME,
		{ kind: 'git', actor: 'test', emit: (l: string) => lines.push(l), ...over },
		{ healthMs }
	);

let base = '';
describe.skipIf(!ready)('an app built from a Dockerfile, on the real engine', () => {
	beforeAll(() => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		const db = createDb(`${base}/panel.db`);
		runMigrations(db);
		Object.assign(state, { dataDir: base, appKey: randomBytes(32).toString('base64'), db });
		registerImages();
		insertImageApp(NAME, source, settings('/version'), db);
	});
	afterAll(() => {
		quietly(() => docker('rm', '-f', container));
		quietly(() =>
			docker('volume', 'rm', ...docker('volume', 'ls', '-q', '-f', `name=${NAME}`).split('\n'))
		);
		quietly(() => docker('network', 'rm', `${NAME}_default`));
		for (const id of docker('images', '-q', `localhost/atc-build/${NAME}`)
			.split('\n')
			.filter(Boolean))
			quietly(() => docker('rmi', '-f', id));
		rmSync(base, { recursive: true, force: true });
	});

	let first: string | null = null;
	it('builds and starts it, with the values as they were typed', async () => {
		repo.files = app('one');
		const out = await deployNow();
		expect(out, lines.join('\n')).toMatchObject({ status: 'ok' });
		first = out.releaseDir;
		expect(answer('version')).toBe('one');
		expect(answer('word')).toBe('a$b');
		expect(existsSync(first!)).toBe(false);
		docker('exec', container, 'sh', '-c', 'echo kept > /data/v');
	});

	it('gives the place back to the version before when the new one exits', async () => {
		repo.files = app('bad', 'exit 3');
		const out = await deployNow();
		expect(out.status, lines.join('\n')).toBe('rolled_back');
		expect(answer('version')).toBe('one');
	});

	it('and when it runs but never answers', async () => {
		repo.files = app('deaf', 'exec sleep 3600');
		const out = await deployNow({}, 3000);
		expect(out.status, lines.join('\n')).toBe('rolled_back');
		expect(answer('version')).toBe('one');
		// only the one that works is kept
		expect(await keptImages(NAME, agent)).toHaveLength(1);
	});

	it('does not touch what runs when the build fails', async () => {
		repo.files = { Dockerfile: 'FROM busybox:1.36\nRUN echo no >&2; exit 7\n' };
		const id = docker('inspect', '-f', '{{.Id}}', container);
		const all = () => docker('ps', '-aq').split('\n').length;
		const there = all();
		expect((await deployNow()).status).toBe('failed');
		// regression: the older builder left the container of the step that failed
		expect(all()).toBe(there);
		expect(docker('inspect', '-f', '{{.Id}}', container)).toBe(id);
	});

	it('comes back to an earlier version without a build, the data kept', async () => {
		repo.files = app('two');
		expect((await deployNow()).status, lines.join('\n')).toBe('ok');
		expect(answer('version')).toBe('two');
		repo.files = {};
		expect((await deployNow({ kind: 'rollback', releaseDir: first })).status).toBe('ok');
		expect(answer('version')).toBe('one');
		expect(docker('exec', container, 'cat', '/data/v')).toBe('kept');
	});

	it('starts by hand without asking a registry, and makes an image that is gone again', async () => {
		const run = (verb: 'down' | 'up') =>
			follow(stackJob(getStack(NAME), verb), (l) => lines.push(l));
		await run('down');
		await run('up');
		expect(answer('version')).toBe('one');
		await run('down');
		for (const tag of await keptImages(NAME, agent)) docker('rmi', '-f', tag);
		repo.files = app('one again');
		// the base image of then, by its digest, although the settings name another Dockerfile by now
		const notes = () =>
			notesIn(readFileSync(`${getStack(NAME).dir}/compose.yaml`, 'utf8')) as BuildNotes;
		const base = 'docker.io/library/busybox:1.36';
		// the older builder neither tells nor can be told
		if (kit) expect(notes().bases?.[base]).toMatch(/^sha256:/);
		saveSettings(NAME, { ...settings('/version'), dockerfile: 'docker/None' });
		lines.length = 0;
		await run('up');
		expect(answer('version')).toBe('one again');
		const said = lines.join('\n');
		if (kit) expect(said).toContain(`${base}=docker-image://${base}@${notes().bases![base]}`);
		expect(said).not.toContain('once more');
		saveSettings(NAME, settings('/version'));
	});

	// regression: with a base image nobody has any more (or an engine that cannot be told which) today's
	// was taken without a word, under the name of the old image
	it('makes no other image in the place of one whose base images cannot be had', async () => {
		const file = `${getStack(NAME).dir}/compose.yaml`;
		const good = readFileSync(file, 'utf8');
		const model = JSON.parse(good) as Record<string, Partial<BuildNotes>>;
		const notes = Object.values(model).find((v) => v.commit)!;
		notes.bases = { 'docker.io/library/busybox:1.36': `sha256:${'0'.repeat(64)}` };
		const run = (verb: 'down' | 'up') =>
			follow(stackJob(getStack(NAME), verb), (l) => lines.push(l));
		await run('down');
		const tags = await keptImages(NAME, agent);
		for (const tag of tags) {
			docker('tag', tag, `${NAME}-aside`);
			docker('rmi', '-f', tag);
		}
		writeFileSync(file, JSON.stringify(model));
		await expect(run('up')).rejects.toThrow(kit ? NAME : /BuildKit/);
		expect(await keptImages(NAME, agent)).toEqual([]);
		expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(model));
		writeFileSync(file, good);
		await run('up');
		expect(answer('version')).toBe('one again');
		docker('rmi', `${NAME}-aside`);
	});

	// what a rebuild cannot promise: the very same image, by its id
	it('gives the very image back out of a backup', async () => {
		const run = (verb: 'down' | 'up') =>
			follow(stackJob(getStack(NAME), verb), (l) => lines.push(l));
		const spec = {
			kind: 'local' as const,
			path: `${base}/restic`,
			password: 'x'.repeat(20)
		};
		await agent.call('restic.init', { repo: spec, ownFolder: true });
		saveSettings(NAME, { ...settings('/version'), saveImage: true });
		const image = (await imageToSave(NAME, state.db!, agent))!;
		const id = docker('image', 'inspect', '-f', '{{.Id}}', image);
		const content = await contentHere(image, agent);
		expect(content).toMatch(/^[0-9a-f]{64}$/);
		const { snapshotId } = await agent.call('restic.backup', {
			repo: spec,
			paths: [],
			exclude: [],
			tags: ['docker', `stack:${NAME}`, IMAGE_TAG],
			stdinCommand: ['docker', 'save', image],
			stdinFilename: SAVED_IMAGE
		});
		await run('down');
		docker('rmi', '-f', image);
		repo.files = {};
		const file = `${base}/image.tar`;
		const dump = () =>
			agent.call('restic.dump', {
				repo: spec,
				snapshot: snapshotId!,
				path: `/${SAVED_IMAGE}`,
				outFile: file
			});
		const emit = (l: string) => lines.push(l);
		const read = () => readFileSync(`${getStack(NAME).dir}/compose.yaml`, 'utf8');
		const back = () => loadSaved(NAME, read(), { agent, emit, file, content, dump });
		expect(await back()).toBeNull();
		expect(docker('image', 'inspect', '-f', '{{.Id}}', image), lines.join('\n')).toBe(id);
		expect(existsSync(file)).toBe(false);

		// regression: another image under that name passed for the one of the backup
		docker('rmi', '-f', image);
		// the builder keeps the base of a build to itself: no image of that name is here for it
		docker('pull', '-q', 'busybox:1.36');
		docker('tag', 'busybox:1.36', image);
		const strange = await contentHere(image, agent);
		expect(strange).not.toBe(content);
		const next = imageIn(NAME, (await back())!)!;
		expect(next).not.toBe(image);
		expect(await contentHere(next, agent), lines.join('\n')).toBe(content);
		expect(await contentHere(image, agent)).toBe(strange);
		// while a name is another image's nothing is tried under it
		await dump();
		const load = () => agent.call('docker.image.load', { path: file, tag: image, trial: true });
		await expect(load()).rejects.toMatchObject({ code: 'conflict' });
		docker('rmi', '-f', image, next);

		// a trial on the engine itself leaves no image and no container
		expect(await agent.call('docker.image.saved', { path: file })).toEqual({
			tag: image,
			content,
			problem: null
		});
		await load();
		expect(await keptImages(NAME, agent)).toEqual([]);
		expect(docker('ps', '-aq', '-f', 'name=atc-image-trial')).toBe('');
		// one byte of a layer turned: the lists read as before
		const bytes = readFileSync(file);
		bytes[Math.floor(bytes.length / 2)] ^= 0xff;
		writeFileSync(file, bytes);
		const hurt = await agent.call('docker.image.saved', { path: file });
		expect(hurt.content).toBeNull();
		await expect(load()).rejects.toMatchObject({ code: 'bad_request' });

		expect(await back()).toBeNull();
		await run('up');
		expect(answer('version')).toBe('one again');
	});

	it('brings an app whose deploy was cut before its file was written back to nothing', async () => {
		const cut = `${NAME}-cut`;
		insertImageApp(cut, source, settings('/version'));
		const now = new Date().toISOString();
		const row = state
			.db!.insert(deploy)
			.values({
				targetKind: 'stack',
				targetId: cut,
				kind: 'git',
				status: 'running',
				actor: 'test',
				startedAt: now,
				switchedAt: now,
				startedWith: sealFiles({ compose: '{}', previous: null }),
				releaseDir: `${imageHome(cut)}/releases/20261229-100000`
			})
			.returning()
			.get();
		const said: string[] = [];
		await recoverImage(row, (l) => said.push(l)).catch((e: unknown) => {
			throw new Error(said.join('\n'), { cause: e });
		});
		await recoverImage(row, () => undefined);
		expect(existsSync(`${getStack(cut).dir}/compose.yaml`)).toBe(false);
	});

	it('leaves nothing when it is removed', async () => {
		saveSettings(NAME, settings(''));
		await follow(deleteStack(getStack(NAME), true), (l) => lines.push(l));
		expect(getImageApp(NAME)).toBeUndefined();
		expect(await keptImages(NAME, agent)).toEqual([]);
		expect(docker('ps', '-aq', '-f', `name=${NAME}`)).toBe('');
		expect(docker('volume', 'ls', '-q', '-f', `name=${NAME}`)).toBe('');
		expect(existsSync(imageHome(NAME))).toBe(false);
	});
});

// The files the panel writes for a repository without a Dockerfile, built and started for real.
const HELLO = 'def hello(request):\n    return HttpResponse("django")\n';
const PROJECTS: [string, Record<string, string>][] = [
	[
		'flask',
		{
			'requirements.txt': 'flask\n',
			'app.py': `import os
from flask import Flask
site = Flask(__name__)
@site.get("/")
def home():
    open("/data/seen", "w").write("x")
    return "flask"
`
		}
	],
	[
		'fastapi',
		{
			'pyproject.toml':
				'[project]\nname = "x"\nversion = "1"\nrequires-python = ">=3.11"\ndependencies = ["fastapi"]\n',
			'app/__init__.py': '',
			'app/main.py':
				'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/")\ndef home():\n    open("/data/seen", "w").write("x")\n    return "fastapi"\n'
		}
	],
	// regression: with the server named only in a group that is left out, or a Pipfile without its lock,
	// the image was built and the container ended at its start
	[
		'pipfile',
		{
			Pipfile:
				'[[source]]\nurl = "https://pypi.org/simple"\nverify_ssl = true\nname = "pypi"\n[packages]\nflask = "*"\n',
			'app.py':
				"import os\nfrom flask import Flask\nsite = Flask(__name__)\n@site.get('/')\ndef home():\n    open('/data/seen', 'w').write('x')\n    return 'pipfile'\n"
		}
	],
	[
		'extra',
		{
			'pyproject.toml':
				'[project]\nname = "x"\nversion = "1"\ndependencies = ["flask"]\n[project.optional-dependencies]\nprod = ["gunicorn"]\n',
			'app.py':
				"import os\nfrom flask import Flask\nsite = Flask(__name__)\n@site.get('/')\ndef home():\n    open('/data/seen', 'w').write('x')\n    return 'extra'\n"
		}
	],
	[
		'django',
		{
			'requirements.txt': 'django\n',
			'manage.py': `import os, sys
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "shop.settings")
from django.core.management import execute_from_command_line
execute_from_command_line(sys.argv)
`,
			'shop/__init__.py': '',
			'shop/settings.py': `SECRET_KEY = "x"
ALLOWED_HOSTS = ["*"]
ROOT_URLCONF = "shop.urls"
INSTALLED_APPS = ["django.contrib.contenttypes", "django.contrib.auth"]
DATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": "/data/db.sqlite3"}}
`,
			'shop/urls.py': `from django.http import HttpResponse\nfrom django.urls import path\n${HELLO}urlpatterns = [path("", hello)]\n`,
			'shop/wsgi.py':
				'import os\nfrom django.core.wsgi import get_wsgi_application\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "shop.settings")\napplication = get_wsgi_application()\n'
		}
	],
	[
		'go',
		{
			'go.mod': 'module example.test/shop\n\ngo 1.22\n',
			'word.txt': 'go',
			'cmd/shop/main.go': `package main

import (
	"net/http"
	"os"
	"time"
)

func main() {
	if _, err := time.LoadLocation("Europe/Istanbul"); err != nil {
		panic(err)
	}
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		word, _ := os.ReadFile("word.txt")
		if err := os.WriteFile("/data/seen", word, 0o644); err != nil {
			word = []byte(err.Error())
		}
		w.Write(word)
	})
	panic(http.ListenAndServe(":"+os.Getenv("PORT"), nil))
}
`
		}
	]
];
describe.skipIf(!ready)('a repository without a Dockerfile, on the real engine', () => {
	let base = '';
	const names = PROJECTS.map(([kind]) => `${NAME}-${kind}`);
	beforeAll(() => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		const db = createDb(`${base}/panel.db`);
		runMigrations(db);
		Object.assign(state, { dataDir: base, appKey: randomBytes(32).toString('base64'), db });
		registerImages();
	});
	afterAll(async () => {
		for (const name of names)
			await follow(deleteStack(getStack(name), true), () => undefined).catch(() => undefined);
		rmSync(base, { recursive: true, force: true });
	});
	it.each(PROJECTS)(
		'%s is built, answers and keeps its data',
		{ timeout: 900_000 },
		async (kind, files) => {
			const name = `${NAME}-${kind}`;
			repo.files = files;
			insertImageApp(name, source, settings('/'));
			const said: string[] = [];
			const out = await runImageDeploy(
				name,
				{ kind: 'git', actor: 'test', emit: (l: string) => said.push(l) },
				{ healthMs: 60_000 }
			);
			expect(out, said.join('\n')).toMatchObject({ status: 'ok' });
			const ip = docker(
				...['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'],
				`${name}-${name}-1`
			);
			const res = await fetch(`http://${ip}:8080/`);
			expect(await res.text(), said.join('\n')).toContain(kind);
			expect(docker('exec', `${name}-${name}-1`, 'id', '-un')).toBe('app');
			expect(docker('exec', `${name}-${name}-1`, 'ls', '/data')).not.toBe('');
		}
	);
});
