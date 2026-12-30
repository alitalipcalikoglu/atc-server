import { describe, expect, it } from 'vitest';
import { gitHead, parseRefs, parseSource, readSource, sha256Hex, sourceName } from './source.js';

const pkt = (s: string) => (Buffer.byteLength(s) + 4).toString(16).padStart(4, '0') + s;
const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);
const refsText = (head = 'main') =>
	pkt('# service=git-upload-pack\n') +
	'0000' +
	pkt(`${C1} HEAD\0multi_ack symref=HEAD:refs/heads/${head} agent=git/2\n`) +
	pkt(`${C1} refs/heads/${head}\n`) +
	pkt(`${C2} refs/heads/dev\n`) +
	pkt(`${C2} refs/tags/v1^{}\n`) +
	'0000';

type Answer = { status: number; text?: string; type?: string; truncated?: boolean };
const fakeGet = (answers: Record<string, Answer>) => {
	const asked: string[] = [];
	const get = (url: string) => {
		asked.push(url);
		const a = answers[url] ?? { status: 404 };
		return Promise.resolve({
			status: a.status,
			text: a.text ?? '',
			type: a.type ?? 'text/plain',
			truncated: a.truncated
		});
	};
	return { get, asked };
};

describe('source addresses', () => {
	it('reads Docker Hub pages and image names as images', () => {
		expect(parseSource('https://hub.docker.com/_/nginx')).toEqual({
			kind: 'image',
			image: 'nginx'
		});
		expect(parseSource('https://hub.docker.com/r/louislam/uptime-kuma/tags')).toEqual({
			kind: 'image',
			image: 'louislam/uptime-kuma'
		});
		expect(parseSource('https://hub.docker.com/repository/docker/acme/app/general')).toEqual({
			kind: 'image',
			image: 'acme/app'
		});
		expect(parseSource('ghcr.io/acme/app:1.2')).toEqual({
			kind: 'image',
			image: 'ghcr.io/acme/app:1.2'
		});
		expect(parseSource('redis')).toEqual({ kind: 'image', image: 'redis' });
	});

	it('reads repositories and files in them on GitHub, GitLab, Gitea and others', () => {
		expect(parseSource('https://github.com/acme/notes')).toEqual({
			kind: 'git',
			repo: 'https://github.com/acme/notes',
			branch: null,
			path: null
		});
		expect(parseSource('https://git.example.org/team/sub/notes.git')).toEqual({
			kind: 'git',
			repo: 'https://git.example.org/team/sub/notes',
			branch: null,
			path: null
		});
		expect(parseSource('https://github.com/acme/notes/tree/stable')).toMatchObject({
			branch: 'stable'
		});
		expect(parseSource('https://github.com/acme/notes/blob/main/deploy/compose.yaml')).toEqual({
			kind: 'git',
			repo: 'https://github.com/acme/notes',
			branch: 'main',
			path: 'deploy/compose.yaml'
		});
		expect(
			parseSource('https://raw.githubusercontent.com/acme/notes/main/docker-compose.yml')
		).toMatchObject({ repo: 'https://github.com/acme/notes', path: 'docker-compose.yml' });
		expect(parseSource('https://gitlab.com/g/s/notes/-/blob/main/compose.yml')).toMatchObject({
			repo: 'https://gitlab.com/g/s/notes',
			branch: 'main'
		});
		expect(
			parseSource('https://codeberg.org/acme/notes/src/branch/main/compose.yml')
		).toMatchObject({
			repo: 'https://codeberg.org/acme/notes',
			path: 'compose.yml'
		});
		expect(parseSource('https://example.com/files/stack.yml')).toEqual({
			kind: 'url',
			url: 'https://example.com/files/stack.yml'
		});
	});

	it('refuses what is none of them', () => {
		for (const bad of [
			'http://github.com/acme/notes',
			'https://user:pw@github.com/acme/notes',
			'https://github.com/acme',
			'ftp://x/y',
			'not an image!',
			'https://github.com/acme/notes/blob/main/a%2F..%2F..%2Fx.yml',
			// regression: threw instead of being refused
			'https://github.com/acme/%zz',
			'',
			'x'.repeat(501)
		])
			expect(parseSource(bad), bad).toBeNull();
	});

	it('names the template after the repository, image or folder', () => {
		expect(sourceName(parseSource('ghcr.io/acme/notes:2')!)).toBe('notes');
		expect(sourceName(parseSource('https://github.com/acme/wiki.git')!)).toBe('wiki');
		expect(sourceName(parseSource('https://example.com/apps/board/compose.yml')!)).toBe('board');
	});
});

describe('reading a source', () => {
	it('parses the advertised refs: default branch, branches and peeled tags', () => {
		const r = parseRefs(refsText('trunk'));
		expect(r.head).toBe('trunk');
		expect(r.refs.get('refs/heads/dev')).toBe(C2);
		expect(r.refs.get('refs/tags/v1^{}')).toBe(C2);
		expect(r.whole).toBe(true);
		// regression: `12zz` was read as a length, and a line that ends early as a whole one
		for (const broken of [refsText().slice(0, -30), `${refsText()}12zz${C1} refs/heads/x\n`])
			expect(parseRefs(broken).whole, broken.slice(-20)).toBe(false);
	});

	// regression: only names of ASCII letters were taken; a branch and a tag of one name were mixed
	it('reads names in any script, and a tag beside a branch of the same name', async () => {
		const repo = 'https://github.com/acme/notes';
		const text =
			refsText().replace(/0000$/, '') +
			pkt(`${C1} refs/heads/özellik/giriş\n`) +
			pkt(`${C1} refs/heads/both\n`) +
			pkt(`${C2} refs/tags/both\n`) +
			'0000';
		const raw = 'https://raw.githubusercontent.com/acme/notes';
		const file = { status: 200, text: 'services: {}\n' };
		const { get } = fakeGet({
			[`${repo}.git/info/refs?service=git-upload-pack`]: { status: 200, text },
			[`${raw}/${C1}/${encodeURIComponent('dağıtım')}/a%20b%23.yaml`]: file,
			[`${raw}/${C1}/compose.yaml`]: file,
			[`${raw}/${C2}/compose.yaml`]: file
		});
		const read = (address: string) => readSource(parseSource(address) as never, get);
		expect(await read(`${repo}/blob/özellik/giriş/dağıtım/a%20b%23.yaml`)).toMatchObject({
			branch: 'özellik/giriş',
			path: 'dağıtım/a b#.yaml',
			ref: 'heads'
		});
		expect(await read(`${raw}/refs/tags/both/compose.yaml`)).toMatchObject({
			revision: C2,
			ref: 'tags'
		});
		expect(await read(`${raw}/refs/heads/both/compose.yaml`)).toMatchObject({ revision: C1 });
		// what was stored is read as it was stored, not guessed again
		const src = { kind: 'git' as const, repo, known: true as const };
		expect(
			await readSource({ ...src, branch: 'both', path: 'compose.yaml', ref: 'tags' }, get)
		).toMatchObject({ revision: C2, branch: 'both' });
		await expect(
			readSource({ ...src, branch: 'both/gone', path: 'compose.yaml' }, get)
		).rejects.toThrow('branch both/gone not found');
	});

	it('says when the list of branches was cut or is broken', async () => {
		const repo = 'https://github.com/acme/notes';
		const text = refsText().slice(0, -30);
		const at = (truncated: boolean) =>
			fakeGet({
				[`${repo}.git/info/refs?service=git-upload-pack`]: { status: 200, text, truncated }
			}).get;
		await expect(gitHead(repo, 'gone', at(true))).rejects.toThrow('part of the long list');
		await expect(gitHead(repo, 'gone', at(false))).rejects.toMatchObject({ code: 'not_git' });
	});

	it('follows the default branch or a named one', async () => {
		const { get } = fakeGet({
			'https://github.com/acme/notes.git/info/refs?service=git-upload-pack': {
				status: 200,
				text: refsText()
			}
		});
		expect(await gitHead('https://github.com/acme/notes', null, get)).toMatchObject({
			branch: 'main',
			commit: C1
		});
		expect(await gitHead('https://github.com/acme/notes', 'v1', get)).toMatchObject({ commit: C2 });
		await expect(gitHead('https://github.com/acme/notes', 'gone', get)).rejects.toMatchObject({
			code: 'not_found'
		});
	});

	// regression: gitlab-runner advertises more refs than are read; its default branch was "not found"
	it('uses HEAD for the default branch when the list was cut before it', async () => {
		const cut =
			pkt('# service=git-upload-pack\n') +
			'0000' +
			pkt(`${C1} HEAD\0symref=HEAD:refs/heads/main\n`);
		const { get } = fakeGet({
			'https://gitlab.com/g/r.git/info/refs?service=git-upload-pack': {
				status: 200,
				text: cut,
				truncated: true
			}
		});
		expect(await gitHead('https://gitlab.com/g/r', null, get)).toMatchObject({
			branch: 'main',
			commit: C1
		});
		expect(await gitHead('https://gitlab.com/g/r', 'main', get)).toMatchObject({
			branch: 'main',
			commit: C1
		});
	});

	// regression: `feature/login` was read as the branch `feature`, and its file as `login/…`
	it('tells a branch with slashes from the path that follows it', async () => {
		const repo = 'https://github.com/acme/notes';
		const raw = `https://raw.githubusercontent.com/acme/notes/${C2}`;
		const { get } = fakeGet({
			[`${repo}.git/info/refs?service=git-upload-pack`]: {
				status: 200,
				// a letter outside ASCII before it: the lengths of the list count bytes
				text:
					refsText().replace(/0000$/, '') +
					pkt(`${C1} refs/heads/çiçek\n`) +
					pkt(`${C2} refs/heads/feature/login\n`) +
					'0000'
			},
			[`${raw}/deploy/compose.yaml`]: { status: 200, text: 'services: {}\n' }
		});
		for (const address of [
			`${repo}/blob/feature/login/deploy/compose.yaml`,
			`${repo}/tree/feature/login/deploy`,
			'https://raw.githubusercontent.com/acme/notes/refs/heads/feature/login/deploy/compose.yaml'
		])
			expect(await readSource(parseSource(address) as never, get), address).toMatchObject({
				revision: C2,
				branch: 'feature/login',
				path: 'deploy/compose.yaml'
			});
		await expect(
			readSource(parseSource(`${repo}/tree/feature/login/other`) as never, get)
		).rejects.toThrow('in other');
		await expect(
			readSource(parseSource(`${repo}/tree/feature/gone`) as never, get)
		).rejects.toThrow('branch feature/gone not found');
	});

	it('finds the compose file at the commit, trying the hosts raw addresses in turn', async () => {
		const repo = 'https://git.example.org/acme/notes';
		const { get, asked } = fakeGet({
			[`${repo}.git/info/refs?service=git-upload-pack`]: { status: 200, text: refsText() },
			// a web page instead of the file is not the file
			[`${repo}/-/raw/${C1}/compose.yaml`]: { status: 200, text: '<html>', type: 'text/html' },
			[`${repo}/raw/commit/${C1}/docker-compose.yml`]: { status: 200, text: 'services: {}\n' }
		});
		const got = await readSource({ kind: 'git', repo, branch: null, path: null }, get);
		expect(got).toEqual({
			revision: C1,
			compose: 'services: {}\n',
			branch: 'main',
			path: 'docker-compose.yml',
			ref: 'heads'
		});
		expect(asked).toContain(`${repo}/raw/${C1}/compose.yml`);
	});

	it('reports a private repository, a missing file and a file too large', async () => {
		const repo = 'https://github.com/acme/secret';
		await expect(
			readSource({ kind: 'git', repo, branch: null, path: null }, fakeGet({}).get)
		).rejects.toMatchObject({ code: 'not_found' });
		const page = fakeGet({
			[`${repo}.git/info/refs?service=git-upload-pack`]: { status: 200, text: '<html>' }
		});
		await expect(
			readSource({ kind: 'git', repo, branch: null, path: null }, page.get)
		).rejects.toMatchObject({ code: 'not_git' });
		const refs = { status: 200, text: refsText() };
		await expect(
			readSource(
				{ kind: 'git', repo, branch: null, path: null },
				fakeGet({ [`${repo}.git/info/refs?service=git-upload-pack`]: refs }).get
			)
		).rejects.toMatchObject({ code: 'not_found' });
		await expect(
			readSource(
				{ kind: 'url', url: 'https://x.test/c.yml' },
				fakeGet({ 'https://x.test/c.yml': { status: 200, text: 'x', truncated: true } }).get
			)
		).rejects.toMatchObject({ code: 'too_large' });
	});

	it('gives a compose address the SHA-256 of its text as revision', async () => {
		const { get } = fakeGet({ 'https://x.test/c.yml': { status: 200, text: 'services:\n' } });
		expect(await readSource({ kind: 'url', url: 'https://x.test/c.yml' }, get)).toEqual({
			revision: sha256Hex('services:\n'),
			compose: 'services:\n'
		});
	});
});
