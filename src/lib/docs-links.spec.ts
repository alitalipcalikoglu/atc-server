import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { docPath, docUrl, type DocLocale, type DocName } from './docs-links.js';
import { SEARCH_PAGES } from './search-pages.js';

type Heading = { level: number; text: string; slug: string; anchor: string };

/** The headings of a document with the anchors GitHub gives them. */
function headings(file: string): Heading[] {
	const out: Heading[] = [];
	let code = false;
	for (const line of readFileSync(file, 'utf8').split('\n')) {
		if (line.startsWith('```')) code = !code;
		const found = code ? null : /^(#{1,6}) (.+)$/.exec(line);
		if (!found) continue;
		const text = found[2].trim();
		const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase();
		const slug = plain.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replaceAll(' ', '-');
		const same = out.filter((h) => h.slug === slug).length;
		out.push({ level: found[1].length, text, slug, anchor: same ? `${slug}-${same}` : slug });
	}
	return out;
}
/** The name of a menu entry or tab in a language: the documents of that language have it as heading. */
const named = (label: unknown, locale: DocLocale): string => {
	const say = label as (inputs: object, options: { locale: DocLocale }) => string;
	return say({}, { locale });
};
const docOf = (path: string): DocName => (path === '/' ? 'home' : (path.slice(1) as DocName));
const mdIn = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.md'));
/** Every Turkish document and its English one. The glossary is about Turkish terms only. */
const PAIRS: Record<string, string> = {
	'README.md': 'README.en.md',
	'docs/README.md': 'docs/en/README.md',
	'docs/KURULUM.md': 'docs/en/installation.md',
	'docs/panel-guvenligi.md': 'docs/en/panel-security.md',
	'docs/terminal.md': 'docs/en/terminal.md',
	'docs/dosyalar.md': 'docs/en/files.md',
	'docs/sunucu.md': 'docs/en/server.md',
	'docs/vpn.md': 'docs/en/vpn.md',
	'docs/sunucular.md': 'docs/en/servers.md',
	'docs/siteler.md': 'docs/en/sites.md',
	'docs/izleme.md': 'docs/en/monitoring.md',
	'docs/uygulamalar.md': 'docs/en/apps.md',
	'docs/docker.md': 'docs/en/docker.md',
	'docs/magaza.md': 'docs/en/store.md',
	'docs/veritabanlari.md': 'docs/en/databases.md',
	'docs/posta.md': 'docs/en/mail.md',
	'docs/guvenlik.md': 'docs/en/security.md',
	'docs/yedekleme.md': 'docs/en/backups.md',
	'docs/bildirimler.md': 'docs/en/notifications.md',
	'docs/ayarlar.md': 'docs/en/settings.md',
	'docs/api.md': 'docs/en/api.md',
	'docs/surum-imzasi.md': 'docs/en/release-signing.md',
	'docs/DEVELOPMENT.md': 'docs/en/development.md',
	'docs/YENI-ISLETIM-SISTEMI.md': 'docs/en/new-operating-system.md'
};

describe('docs links', () => {
	it('reads the document of the running release, at the tab, in the language of the panel', () => {
		const base = 'https://github.com/alitalipcalikoglu/atc-server/blob';
		expect(docUrl('server', '1.40.0', 'vpn', 'tr')).toBe(`${base}/v1.40.0/docs/vpn.md`);
		expect(docUrl('server', '1.40.0', 'overview', 'tr')).toBe(`${base}/v1.40.0/docs/sunucu.md`);
		expect(docUrl('settings', null, 'dns', 'tr')).toBe(`${base}/main/docs/ayarlar.md#dns`);
		expect(docUrl('server', '1.40.0', 'vpn', 'en')).toBe(`${base}/v1.40.0/docs/en/vpn.md`);
		expect(docUrl('settings', null, 'dns', 'en')).toBe(`${base}/main/docs/en/settings.md#dns`);
	});

	it('has every document in both languages, with the same headings one below the other', () => {
		const turkish = mdIn('docs').filter((f) => f !== 'GLOSSARY.md');
		expect(Object.keys(PAIRS).sort()).toEqual(
			['README.md', ...turkish.map((f) => `docs/${f}`)].sort()
		);
		expect(Object.values(PAIRS).sort()).toEqual(
			['README.en.md', ...mdIn('docs/en').map((f) => `docs/en/${f}`)].sort()
		);
		const levels = (file: string) => headings(file).map((h) => h.level);
		const blocks = (file: string) => readFileSync(file, 'utf8').split('\n```').length;
		for (const [tr, en] of Object.entries(PAIRS)) {
			expect(levels(en), `${tr} and ${en}`).toEqual(levels(tr));
			expect(blocks(en), `code blocks of ${tr} and ${en}`).toBe(blocks(tr));
		}
	});

	// regression: scheduled tasks, a tab of the Server page, were told of in the document of another
	// page (Monitoring), and pages like Docker and Settings had no document at all
	it.each(['tr', 'en'] as const)(
		'has a document for every page of the menu, with its tabs in their order (%s)',
		(locale) => {
			for (const { path, tabs } of SEARCH_PAGES) {
				const doc = docOf(path);
				const own = docPath(doc, undefined, locale);
				const has = headings(`docs/${own}`);
				const names = Object.values(tabs ?? {}).map((l) => named(l, locale));
				expect(
					has.filter((h) => h.level === 2 && names.includes(h.text)).map((h) => h.text),
					own
				).toEqual(names);
				for (const [tab, label] of Object.entries(tabs ?? {}).slice(1)) {
					const [file, anchor] = docPath(doc, tab, locale).split('#');
					if (file !== own) expect(existsSync(`docs/${file}`), file).toBe(true);
					else expect(has.find((h) => h.anchor === anchor)?.text, tab).toBe(named(label, locale));
				}
			}
		}
	);

	it.each(['tr', 'en'] as const)(
		'lists every document in the index, the pages in the order of the menu (%s)',
		(locale) => {
			const dir = locale === 'en' ? 'docs/en' : 'docs';
			const index = readFileSync(`${dir}/README.md`, 'utf8');
			const listed = [...index.matchAll(/\]\(([\w-]+\.md)\)/g)].map((x) => x[1]);
			expect([...listed].sort()).toEqual(
				mdIn(dir)
					.filter((f) => f !== 'README.md')
					.sort()
			);
			const pages = SEARCH_PAGES.slice(1).map((p) =>
				posix.basename(docPath(docOf(p.path), undefined, locale))
			);
			expect(listed.filter((f) => pages.includes(f))).toEqual(pages);
		}
	);

	it('has no link to a document or heading that is not there', () => {
		const broken: string[] = [];
		for (const from of [...Object.entries(PAIRS).flat(), 'docs/GLOSSARY.md']) {
			for (const [, link] of readFileSync(from, 'utf8').matchAll(/\]\(([^)\s]+)\)/g)) {
				if (/^[a-z]+:/.test(link)) continue;
				const [file, anchor] = link.split('#') as [string, string?];
				const target = file ? posix.join(posix.dirname(from), file) : from;
				if (!existsSync(target)) broken.push(`${from}: ${link}`);
				else if (anchor && !headings(target).some((h) => h.anchor === anchor))
					broken.push(`${from}: ${link}`);
			}
		}
		expect(broken).toEqual([]);
	});
});
