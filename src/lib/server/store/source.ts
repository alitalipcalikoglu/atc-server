// Where an imported template comes from, and how its current version is read there. One box takes
// three kinds of address:
//   - an image: a Docker Hub page (hub.docker.com/_/nginx, /r/owner/app) or a name (ghcr.io/o/app:1);
//   - a Git repository (any host: its HEAD comes from the standard smart-HTTP ref list), optionally
//     a compose file in it (…/blob/<branch>/deploy/compose.yaml);
//   - a compose file at any HTTPS address.
// Every request goes through the SSRF-checked fetch: HTTPS, public addresses, no redirects.
import { errMessage } from '#lib/shared/error-message.js';
import { createHash } from 'node:crypto';
import { safeFetch } from '#lib/server/platform/safe-fetch.js';

export type SourceRef =
	| { kind: 'image'; image: string }
	| {
			kind: 'git';
			repo: string;
			branch: string | null;
			path: string | null;
			/** What `branch` names, when the address says it; else a branch, or a tag without one. */
			ref?: RefKind;
			/**
			 * `branch` and `path` are known apart, as the repository told them once. As an address writes
			 * them the end of the name is a guess (`gitHead`), and guessed again it could change.
			 */
			known?: true;
	  }
	| { kind: 'url'; url: string };

/** What a source said last: its revision (commit, or SHA-256 of the file) and the compose text. */
export type SourceFile = {
	revision: string;
	compose: string;
	branch?: string;
	path?: string;
	ref?: RefKind;
};
type RefKind = 'heads' | 'tags';

export class SourceFetchError extends Error {
	constructor(
		readonly code: 'unreachable' | 'not_found' | 'too_large' | 'not_git',
		message: string
	) {
		super(message);
	}
}

const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const MAX_COMPOSE = 64 * 1024;
const MAX_REFS = 2 * 1024 * 1024;
const IMAGE =
	/^(?:[a-z0-9]([a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?\/)?[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*(?::\w[\w.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;

/** Names of folders and files in any script; none that leads elsewhere as part of an address. */
const safePath = (parts: string[]): string | null =>
	parts.length && parts.every((p) => !/[\p{Cc}/\\]/u.test(p) && !/^\.{0,2}$/.test(p))
		? parts.join('/')
		: null;

/** The source an address names, or null when it is none of the three kinds. */
export function parseSource(input: string): SourceRef | null {
	const raw = input.trim();
	if (raw.length === 0 || raw.length > 500) return null;
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw))
		return IMAGE.test(raw) ? { kind: 'image', image: raw } : null;
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:' || u.username || u.password) return null;
	const host = u.hostname.toLowerCase();
	let parts: string[];
	try {
		parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
	} catch {
		return null; // a `%` that starts no character
	}

	if (host === 'hub.docker.com') {
		const name =
			parts[0] === '_'
				? parts[1]
				: parts[0] === 'r'
					? parts.slice(1, 3).join('/')
					: parts[0] === 'repository' && parts[1] === 'docker'
						? parts.slice(2, 4).join('/')
						: undefined;
		return name && IMAGE.test(name) ? { kind: 'image', image: name } : null;
	}

	const clean = safePath(parts) !== null;
	const file = /\.ya?ml$/i.test(u.pathname);
	const at = (marker: string[]): number =>
		parts.findIndex((_, i) => marker.every((m, j) => parts[i + j] === m));
	const repoOf = (n: number) => `https://${u.host}/${parts.slice(0, n).join('/')}`;
	const ref = (n: number, skip: number) => {
		const path = safePath(parts.slice(n + skip + 1));
		const branch = parts[n + skip];
		return path && branch ? { kind: 'git' as const, repo: repoOf(n), branch, path } : null;
	};
	if (file) {
		if (host === 'raw.githubusercontent.com' && parts.length >= 4) {
			// …/refs/heads/<branch>/<path> says what …/<branch>/<path> leaves open
			const [, , refs, named] = parts;
			const said = refs === 'refs' && (named === 'heads' || named === 'tags') ? named : null;
			if (said) parts.splice(2, 2);
			const path = safePath(parts.slice(3));
			return path && parts[2]
				? {
						kind: 'git',
						repo: `https://github.com/${parts[0]}/${parts[1]}`,
						branch: parts[2],
						path,
						...(said ? { ref: said } : {})
					}
				: null;
		}
		// GitLab …/-/blob/<branch>/<path>, Gitea/Forgejo …/src/branch/<branch>/<path>, GitHub …/blob/…
		for (const [marker, skip] of [
			[['-', 'blob'], 2],
			[['-', 'raw'], 2],
			[['src', 'branch'], 2],
			[['raw', 'branch'], 2],
			[['blob'], 1]
		] as const) {
			const n = at([...marker]);
			if (n >= 2) return clean ? ref(n, skip) : null;
		}
		return { kind: 'url', url: u.href };
	}
	if (parts.length < 2 || !clean) return null;
	// a repository page: …/tree/<branch>[/<folder>] (GitHub, GitLab …/-/tree/…, Gitea …/src/branch/…);
	// where the name of the branch ends only the repository knows (`gitHead`)
	for (const [marker, skip] of [
		[['-', 'tree'], 2],
		[['src', 'branch'], 2],
		[['tree'], 1]
	] as const) {
		const n = at([...marker]);
		if (n >= 2 && parts[n + skip])
			return { kind: 'git', repo: repoOf(n), branch: parts.slice(n + skip).join('/'), path: null };
	}
	const last = parts.length - 1;
	parts[last] = parts[last].replace(/\.git$/, '');
	return { kind: 'git', repo: repoOf(parts.length), branch: null, path: null };
}

export const sha256Hex = (text: string): string =>
	createHash('sha256').update(text, 'utf8').digest('hex');

type Get = (
	url: string,
	maxBytes: number
) => Promise<{ status: number; text: string; truncated?: boolean; type: string }>;

const httpGet: Get = async (url, maxBytes) => {
	const res = await safeFetch(url, {
		method: 'GET',
		timeoutMs: 20_000,
		maxBytes,
		redirects: 'return'
	});
	return { ...res, type: res.headers.get('content-type') ?? '' };
};

async function reach(get: Get, url: string, max: number) {
	try {
		return await get(url, max);
	} catch (e) {
		throw new SourceFetchError('unreachable', errMessage(e));
	}
}

/**
 * The refs a Git server advertises (smart HTTP, protocol v0): every Git host answers this the same
 * way. Returns the default branch and the commit of each branch and tag.
 */
export function parseRefs(text: string): {
	head: string | null;
	refs: Map<string, string>;
	/** The list came to its end; false: it was cut, or is not one. */
	whole: boolean;
} {
	// the lengths count bytes: one branch name with a letter outside ASCII put every line after it off
	const bytes = Buffer.from(text, 'utf8');
	const refs = new Map<string, string>();
	let head: string | null = null;
	let i = 0;
	while (i + 4 <= bytes.length) {
		const size = bytes.toString('latin1', i, i + 4);
		if (!/^[0-9a-f]{4}$/i.test(size)) break;
		const len = parseInt(size, 16);
		if (len === 0) {
			i += 4;
			continue;
		}
		if (len < 4 || i + len > bytes.length) break;
		const line = bytes.toString('utf8', i + 4, i + len).replace(/\n$/, '');
		i += len;
		const [main, caps] = line.split('\0');
		const m = /^([0-9a-f]{40}|[0-9a-f]{64}) (\S+)$/.exec(main);
		if (!m) continue;
		refs.set(m[2], m[1]);
		const sym = caps && /(?:^| )symref=HEAD:refs\/heads\/(\S+)/.exec(caps);
		if (sym) head = sym[1];
	}
	return { head, refs, whole: i === bytes.length };
}

/**
 * The branch to follow and its commit now. The name of a branch may hold slashes, and an address
 * writes it in front of the path of the file with nothing between them: the longest beginning that
 * is a branch or a tag is the name, and `rest` is what follows it.
 */
export async function gitHead(
	repo: string,
	named: string | null,
	get: Get = httpGet,
	/** `whole`: all of `named` is the name. */
	{ ref, whole }: { ref?: RefKind; whole?: boolean } = {}
): Promise<{ branch: string; commit: string; ref: RefKind; rest: string[] }> {
	let res = await reach(get, `${repo}.git/info/refs?service=git-upload-pack`, MAX_REFS);
	if (res.status !== 200)
		res = await reach(get, `${repo}/info/refs?service=git-upload-pack`, MAX_REFS);
	if (res.status === 401 || res.status === 403 || res.status === 404)
		throw new SourceFetchError('not_found', 'repository not found or not public');
	if (res.status !== 200 || !res.text.startsWith('001e# service=git-upload-pack'))
		throw new SourceFetchError('not_git', `not a Git repository (HTTP ${res.status})`);
	const { head, refs, whole: all } = parseRefs(res.text);
	if (!all && !res.truncated)
		throw new SourceFetchError('not_git', 'the list of branches the server gave is broken');
	const words = (named ?? head)?.split('/') ?? [];
	// (Git has no branch `a/b` beside a branch `a`: a match says that nothing longer is there)
	for (let n = words.length; n > (whole ? words.length - 1 : 0); n--) {
		const name = words.slice(0, n).join('/');
		const rest = words.slice(n);
		// HEAD comes first in the list, so it is there even when a long list was cut
		const branch = refs.get(`refs/heads/${name}`) ?? (name === head ? refs.get('HEAD') : undefined);
		if (branch && ref !== 'tags') return { branch: name, commit: branch, ref: 'heads', rest };
		const tag = refs.get(`refs/tags/${name}^{}`) ?? refs.get(`refs/tags/${name}`);
		if (tag && ref !== 'heads') return { branch: name, commit: tag, ref: 'tags', rest };
	}
	const commit = words.length ? undefined : refs.get('HEAD');
	if (!commit)
		throw new SourceFetchError(
			'not_found',
			`branch ${named ?? head ?? 'HEAD'} not found${all ? '' : ' in the part of the long list that was read'}`
		);
	return { branch: 'HEAD', commit, ref: 'heads', rest: [] };
}

/** Raw file addresses of the common Git hosts, tried in turn for a host that is not known. */
function rawUrls(repo: string, commit: string, file: string): string[] {
	const path = file.split('/').map(encodeURIComponent).join('/');
	const u = new URL(repo);
	if (u.hostname === 'github.com')
		return [`https://raw.githubusercontent.com${u.pathname}/${commit}/${path}`];
	return [
		`${repo}/-/raw/${commit}/${path}`, // GitLab
		`${repo}/raw/commit/${commit}/${path}`, // Gitea, Forgejo, Codeberg
		`${repo}/raw/${commit}/${path}` // Bitbucket, Gitea before 1.13
	];
}

async function fileAt(get: Get, url: string): Promise<string | null> {
	const res = await reach(get, url, MAX_COMPOSE);
	if (res.status !== 200 || res.type.includes('text/html')) return null;
	if (res.truncated)
		throw new SourceFetchError('too_large', 'the compose file is larger than 64 KB');
	return res.text;
}

/** The compose file of a source now. An image has none: its template is made, not read. */
export async function readSource(
	src: Exclude<SourceRef, { kind: 'image' }>,
	get: Get = httpGet
): Promise<SourceFile> {
	if (src.kind === 'url') {
		const text = await fileAt(get, src.url);
		if (text === null) throw new SourceFetchError('not_found', 'no compose file at this address');
		return { revision: sha256Hex(text), compose: text };
	}
	// (a repository without a branch is stored as HEAD)
	const known = src.known && src.branch !== 'HEAD';
	const named = known
		? src.branch
		: [src.known ? null : src.branch, src.known ? null : src.path].filter((x) => x).join('/') ||
			null;
	const head = await gitHead(src.repo, named, get, { ref: src.ref, whole: src.known });
	const { branch, commit, ref } = head;
	const rest = src.known ? (src.path?.split('/') ?? []) : head.rest;
	const at = rest.length ? safePath(rest) : '';
	if (at === null || (src.path && !at))
		throw new SourceFetchError('not_found', `${named} was not found in the repository`);
	// a file, or the folder (or the top) to look for one in
	for (const path of src.path ? [at] : COMPOSE_NAMES.map((name) => (at ? `${at}/${name}` : name)))
		for (const url of rawUrls(src.repo, commit, path)) {
			const text = await fileAt(get, url);
			if (text !== null) return { revision: commit, compose: text, branch, path, ref };
		}
	throw new SourceFetchError(
		'not_found',
		src.path
			? `${at} was not found in the repository`
			: `no compose.yaml or docker-compose.yml ${at ? `in ${at}` : 'at the top of the repository'}`
	);
}

/** A name for the template: the repository, image or file name. */
export function sourceName(src: SourceRef): string {
	const base =
		src.kind === 'image'
			? (src.image.split('@')[0].split('/').pop() ?? '').replace(/:.*$/, '')
			: src.kind === 'git'
				? (src.repo.split('/').pop() ?? '')
				: (new URL(src.url).pathname.split('/').slice(-2, -1)[0] ?? new URL(src.url).hostname);
	return base || 'app';
}
