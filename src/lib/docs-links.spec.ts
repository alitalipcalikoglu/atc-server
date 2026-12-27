import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOCS, docPath, docUrl, type DocName } from './docs-links.js';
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
/** The Turkish name of a menu entry or tab: the documents are Turkish whatever the panel speaks. */
const named = (label: unknown): string => {
	const say = label as (inputs: object, options: { locale: 'tr' }) => string;
	return say({}, { locale: 'tr' });
};
const docOf = (path: string): DocName => (path === '/' ? 'home' : (path.slice(1) as DocName));

describe('docs links', () => {
	it('reads the document of the running release, at the tab', () => {
		const base = 'https://github.com/alitalipcalikoglu/atc-server/blob';
		expect(docUrl('server', '1.40.0', 'vpn')).toBe(`${base}/v1.40.0/docs/vpn.md`);
		expect(docUrl('server', '1.40.0', 'overview')).toBe(`${base}/v1.40.0/docs/sunucu.md`);
		expect(docUrl('settings', null, 'dns')).toBe(`${base}/main/docs/ayarlar.md#dns`);
	});

	// regression: scheduled tasks, a tab of the Server page, were told of in the document of another
	// page (Monitoring), and pages like Docker and Settings had no document at all
	it('has a document for every page of the menu, with its tabs in their order', () => {
		expect(SEARCH_PAGES.map((p) => docOf(p.path)).sort()).toEqual(Object.keys(DOCS).sort());
		for (const { path, tabs } of SEARCH_PAGES) {
			const doc = docOf(path);
			const has = headings(`docs/${DOCS[doc]}`);
			const names = Object.values(tabs ?? {}).map(named);
			expect(
				has.filter((h) => h.level === 2 && names.includes(h.text)).map((h) => h.text),
				DOCS[doc]
			).toEqual(names);
			for (const [tab, label] of Object.entries(tabs ?? {}).slice(1)) {
				const [file, anchor] = docPath(doc, tab).split('#');
				if (file !== DOCS[doc]) expect(existsSync(`docs/${file}`), file).toBe(true);
				else expect(has.find((h) => h.anchor === anchor)?.text, tab).toBe(named(label));
			}
		}
	});

	it('lists every document in the index, the pages in the order of the menu', () => {
		const index = readFileSync('docs/README.md', 'utf8');
		const listed = [...index.matchAll(/\]\(([\w-]+\.md)\)/g)].map((x) => x[1]);
		const files = readdirSync('docs').filter((f) => f.endsWith('.md') && f !== 'README.md');
		expect([...listed].sort()).toEqual(files.sort());
		const pages = SEARCH_PAGES.slice(1).map((p) => DOCS[docOf(p.path)] as string);
		expect(listed.filter((f) => pages.includes(f))).toEqual(pages);
	});

	it('has no link to a document or heading that is not there', () => {
		const docs = readdirSync('docs').filter((f) => f.endsWith('.md'));
		const broken: string[] = [];
		for (const from of ['README.md', ...docs.map((f) => `docs/${f}`)]) {
			const folder = from.startsWith('docs/') ? 'docs/' : '';
			for (const [, link] of readFileSync(from, 'utf8').matchAll(/\]\(([^)\s]+)\)/g)) {
				if (/^[a-z]+:/.test(link)) continue;
				const [file, anchor] = link.split('#') as [string, string?];
				const target = file ? `${folder}${file}` : from;
				if (!existsSync(target)) broken.push(`${from}: ${link}`);
				else if (anchor && !headings(target).some((h) => h.anchor === anchor))
					broken.push(`${from}: ${link}`);
			}
		}
		expect(broken).toEqual([]);
	});
});
