// A name as people write it, turned into one that fits a folder, an account or a container.

/** Lower-case ASCII slug from a display name ("Blog Sitesi" -> "blog-sitesi"). */
export function slugify(name: string): string {
	const map: Record<string, string> = {
		ç: 'c',
		ğ: 'g',
		ı: 'i',
		ö: 'o',
		ş: 's',
		ü: 'u',
		â: 'a',
		î: 'i',
		û: 'u'
	};
	return name
		.toLowerCase()
		.replace(/[çğıöşüâîû]/g, (c) => map[c] ?? c)
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 63);
}

/**
 * `base`, or with a number behind it when that is taken; never longer than `max`. Shortened before
 * the number is added: two things with one long name got an id the second could not be used with.
 */
export function freeSlug(base: string, taken: (id: string) => boolean, max = 63): string {
	const short = base.slice(0, max).replace(/-+$/, '');
	for (let i = 1; ; i++) {
		const end = i === 1 ? '' : `-${i}`;
		const id = short.slice(0, max - end.length) + end;
		if (!taken(id)) return id;
	}
}
