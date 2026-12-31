// The rules of the texts: the message files, the glossary and the documents.

// Scans rootDir/src and returns all findings, paths relative to rootDir.
/** A key listed twice in a messages file: JSON keeps the last one and the first silently vanishes. */
export function checkMessageKeys(path, text) {
	const out = [];
	const seen = new Map();
	text.split('\n').forEach((line, i) => {
		const m = /^\t"([^"]+)":/.exec(line);
		if (!m) return;
		if (seen.has(m[1]))
			out.push({
				path,
				line: i + 1,
				rule: 'duplicate-key',
				message: `"${m[1]}" is already defined on line ${seen.get(m[1])}`
			});
		else seen.set(m[1], i + 1);
		// package names such as debian-keyring explain themselves
		if (/\b(?:Ubuntu|Debian|Fedora)\b/.test(line) && !m[1].startsWith('deps_role_'))
			out.push({
				path,
				line: i + 1,
				rule: 'os-specific',
				message: 'names one operating system; word it for all of them or pass the name in'
			});
	});
	return out;
}

// glossary: the foreign words the glossary's last column rules out do not appear in the Turkish
// texts. Only its words in Latin letters without Turkish ones that stand alone are looked for
// ("volume", "container"): a Turkish word of that column ("paket", "proje") is right for another
// concept elsewhere, which no pattern can tell. Not prose, and passed over: what stands in quotes
// or in brackets as the gloss of the Turkish term, and what is part of a path, a command or an
// address (`app:blog`, `/volume1/x`). A text that has to name another product's own word is
// listed in GLOSSARY_NAMED with what it names.
const GLOSSARY_NAMED = {
	apps_reload_desc: 'the pm2 command "pm2 reload"',
	docker_field_compose_help: 'the `image` key of a compose file',
	git_accounts_token_help: "GitHub's own scope name `repo`",
	git_accounts_token_help_gitea: "Gitea's own scope name `repository`"
};

/** Words of that column that are Turkish and right for another concept elsewhere. */
const GLOSSARY_TURKISH = new Set(['paket', 'makine', 'proje', 'hizmet', 'istemci', 'eklenti']);

export function foreignTerms(glossary) {
	const out = [];
	for (const row of glossary.split(/\r?\n/)) {
		if (!row.startsWith('| ') || /^\| (Terim|---)/.test(row)) continue;
		const cells = row.split('|').map((c) => c.trim());
		for (const raw of (cells[3] ?? '').split(',')) {
			const word = raw.replace(/\(.*?\)/g, '').trim();
			if (/^[a-z]{3,}$/.test(word) && word !== cells[1] && !GLOSSARY_TURKISH.has(word))
				out.push({ word, term: cells[1] });
		}
	}
	return out;
}

/** Forms of more than one word, which the column's single words do not hold. */
const GLOSSARY_PHRASES = ['iki aşamalı', 'İki aşamalı'].map((word) => ({
	word,
	term: 'iki adımlı doğrulama'
}));

/** Products whose names hold such a word. */
const PRODUCTS = /Better Stack|Uptime Kuma/g;

/** The word by itself, in the plural too, and at the start of a sentence (`Konteynerler`). */
const wordAlone = (word) =>
	new RegExp(
		`(?<![\\p{L}\\d/.:_-])[${word[0]}${word[0].toUpperCase()}]${word.slice(1)}(?:l[ae]r\\p{L}*)?(?![\\p{L}\\d/.:_-])`,
		'u'
	);

/** The user documents (README and docs/*.md) hold to the same terms; code, links and quotes do not count. */
export function checkGlossaryDoc(glossary, path, text) {
	const terms = [...foreignTerms(glossary), ...GLOSSARY_PHRASES];
	const out = [];
	let code = false;
	for (const [i, line] of text.split(/\r?\n/).entries()) {
		if (/^\s*```/.test(line)) {
			code = !code;
			continue;
		}
		if (code) continue;
		const prose = line
			.replace(/`[^`]*`/g, ' ')
			.replace(/\]\([^)]*\)/g, ' ')
			.replace(/https?:\S+/g, ' ')
			.replace(PRODUCTS, ' ')
			.replace(/[“"][^”"]*[”"]/g, ' ')
			.replace(/\([a-z ]+\)/g, ' ');
		for (const { word, term } of terms)
			if (wordAlone(word).test(prose))
				out.push({
					path,
					line: i + 1,
					rule: 'glossary',
					message: `"${word}": the glossary's term is "${term}"`
				});
	}
	return out;
}

const proseOf = (value) =>
	(typeof value === 'string'
		? [value]
		: (Array.isArray(value) ? value : []).flatMap((v) => Object.values(v?.match ?? {}))
	).map((text) =>
		String(text)
			.replace(/\{[^}]*\}/g, ' ')
			.replace(PRODUCTS, ' ')
			.replace(/[“"'‘`][^”"'’`]*[”"'’`]/g, ' ')
			.replace(/\([a-z ]+\)/g, ' ')
	);

export function checkGlossary(glossary, messages) {
	const terms = [...foreignTerms(glossary), ...GLOSSARY_PHRASES];
	const lines = messages.split(/\r?\n/);
	const lineOf = (key) => lines.findIndex((l) => l.startsWith(`\t"${key}":`)) + 1;
	const out = [];
	for (const [key, value] of Object.entries(JSON.parse(messages))) {
		if (key in GLOSSARY_NAMED) continue;
		for (const { word, term } of terms) {
			if (proseOf(value).some((text) => wordAlone(word).test(text)))
				out.push({
					path: 'messages/tr.json',
					line: lineOf(key),
					rule: 'glossary',
					message: `"${word}" in ${key}: the glossary's term is "${term}"`
				});
		}
	}
	return out;
}

/**
 * An entry of a row menu that opens a window ends with "…": what follows is a question, not the
 * act. "Yeniden başlat" of a stack asked first while the same words of a container had the dots.
 * @param {Map<string, string>} files
 * @param {string} messages messages/tr.json
 */
export function checkMenuDots(files, messages) {
	const texts = JSON.parse(messages || '{}');
	const out = [];
	for (const [path, text] of files) {
		if (!path.startsWith('src/') || !path.endsWith('.svelte')) continue;
		for (const item of text.matchAll(/<RowMenuItem\b[\s\S]*?\/>/g)) {
			const key = /\blabel=\{m\.(\w+)\(/.exec(item[0])?.[1];
			const opens = /\bonselect=\{\(\) => \(\w+ = (?:\{|true\b)/.test(item[0]);
			if (!key || !opens || typeof texts[key] !== 'string' || texts[key].endsWith('…')) continue;
			out.push({
				path,
				line: text.slice(0, item.index).split('\n').length,
				rule: 'menu-dots',
				message: `${key} opens a window: its text ends with "…"`
			});
		}
	}
	return out;
}
