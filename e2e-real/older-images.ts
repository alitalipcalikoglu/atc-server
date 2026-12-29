// The version of an app before the one its template names, from its registry: the store test installs
// that one first, so that its update is one between two images and not of an image to itself.
type Version = { numbers: number[]; tag: string };

/** `v2.18.0-alpine` as its start, its numbers and its end. */
const SHAPE = /^((?:[a-z]+-)?v?)(\d+(?:\.\d+)*)((?:-[a-z][a-z0-9]*)*)$/i;
const compare = (a: number[], b: number[]): number => {
	for (let i = 0; i < Math.max(a.length, b.length); i++)
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
	return 0;
};

/**
 * The newest release of the minor version before, with the same start and end. A tag that names a
 * major version alone (`6`) means its newest: the one before is looked for within that major.
 * Without a minor version before, the release before within the same one.
 */
export function olderTag(tag: string, tags: readonly string[]): string | null {
	const [, start, digits, end] = SHAPE.exec(tag) ?? [];
	if (digits === undefined) return null;
	const pinned = digits.split('.').map(Number);
	const all = tags
		.flatMap((t): Version[] => {
			const [, s, d, e] = SHAPE.exec(t) ?? [];
			const numbers = d?.split('.').map(Number) ?? [];
			return numbers.length >= 3 && s === start && e === end ? [{ numbers, tag: t }] : [];
		})
		.sort((a, b) => compare(b.numbers, a.numbers));
	const within = (v: Version): boolean => pinned.every((n, i) => v.numbers[i] === n);
	const now = pinned.length >= 3 ? pinned : all.find(within)?.numbers;
	if (!now) return null;
	const before = all.filter(
		(v) =>
			compare(v.numbers.slice(0, 2), now.slice(0, 2)) < 0 &&
			(pinned.length >= 2 || v.numbers[0] === now[0])
	);
	// some never number a minor version (Nextcloud, Wiki.js): then the release right before
	const release = all.find((v) => compare(v.numbers, now) < 0 && v.numbers[0] === now[0]);
	return (before[0] ?? release)?.tag ?? null;
}

/** Databases and caches keep their version: theirs are not what the store updates. */
const KEPT = /(?:^|\/)(?:postgres|mariadb|mysql|redis|valkey|restic)$/;

/** Asked once more after a while when the line to it does not open. */
async function reach(url: string | URL, headers: Record<string, string> = {}): Promise<Response> {
	const ask = () => fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
	for (let tries = 0; tries < 3; tries++)
		try {
			return await ask();
		} catch {
			await new Promise((done) => setTimeout(done, 15_000));
		}
	return ask();
}

/** What a registry asks for before it answers anybody; null when it gives none now. */
async function tokenFor(refused: Response, repo: string): Promise<string | null> {
	const said = refused.headers.get('www-authenticate') ?? '';
	const part = (key: string) => new RegExp(`${key}="([^"]*)"`).exec(said)?.[1] ?? '';
	const from = new URL(part('realm'));
	from.searchParams.set('service', part('service'));
	from.searchParams.set('scope', `repository:${repo}:pull`);
	const res = await reach(from);
	if (!res.ok) return null;
	const answer = (await res.json()) as { token?: string; access_token?: string };
	const token = answer.token ?? answer.access_token;
	return token ? `Bearer ${token}` : null;
}

/** Every tag of a repository, over the interface all registries share. */
async function tagsOf(host: string, repo: string): Promise<string[]> {
	const tags: string[] = [];
	let url: string | null = `https://${host}/v2/${repo}/tags/list?n=1000`;
	let authorization = '';
	for (let page = 0; url && page < 60; page++) {
		const ask = (): Promise<Response> => reach(url!, authorization ? { authorization } : {});
		let res = await ask();
		// many are asked at once from one address: told to wait, it is asked again. A token may run out
		// in the meantime, or be refused once: so may the asking for one
		let wait = 15_000;
		for (let tries = 0; (res.status === 401 || res.status === 429) && tries < 6; tries++) {
			if (res.status === 429 || tries > 0) {
				await new Promise((done) => setTimeout(done, wait));
				wait = Math.min(wait * 2, 120_000);
			}
			if (res.status === 401) authorization = (await tokenFor(res, repo)) ?? authorization;
			res = await ask();
		}
		if (!res.ok) throw new Error(`${host}/${repo}: ${res.status}`);
		tags.push(...(((await res.json()) as { tags: string[] | null }).tags ?? []));
		const next = /<([^>]+)>;\s*rel="?next/.exec(res.headers.get('link') ?? '')?.[1];
		url = next ? new URL(next, `https://${host}`).href : null;
	}
	return tags;
}

/** The compose file with the version before of each image that has one, and what was changed. */
export async function olderCompose(
	compose: string
): Promise<{ compose: string; changed: { from: string; to: string }[] }> {
	const changed: { from: string; to: string }[] = [];
	const images = new Set([...compose.matchAll(/^\s+image:\s*(\S+)/gm)].map((m) => m[1]));
	for (const image of images) {
		const [, name = '', tag = ''] = /^(.+):([^:/]+)$/.exec(image) ?? [];
		if (!name || KEPT.test(name)) continue;
		const first = name.split('/')[0];
		const own = first.includes('.') && name.includes('/');
		const repo = own ? name.slice(first.length + 1) : name.includes('/') ? name : `library/${name}`;
		const older = olderTag(tag, await tagsOf(own ? first : 'registry-1.docker.io', repo));
		if (!older) continue;
		compose = compose.replaceAll(image, `${name}:${older}`);
		changed.push({ from: `${name}:${older}`, to: image });
	}
	return { compose, changed };
}
