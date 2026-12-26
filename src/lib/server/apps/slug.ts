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
