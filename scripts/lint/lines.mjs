// The rules of a component file read line by line (checkSource); it ends with those of its blocks.
import { checkBlocks } from './blocks.mjs';
import { allowed, isComment, isExempt, norm, stripExprs, tagAt } from './text.mjs';

const RAW_TAG = /<(button|input|select|textarea|table)(?=[\s/>])/;

const CONFIRM_CALL = /(?<![\w.$])(confirm|alert|prompt)\s*\(/;

const TINY_TEXT = /(?<![\w-])text-\[(?:9|10|11)px\]/;

const SMALL_CONTROL = /(?<![\w-])h-[67](?![\w.-])/;

const HINT_TAG = /<Hint(?=[\s/>])/g;

const HINT_BAD_LINE = /<(Button|button)(?=[\s>/])|<(h1|h2|th)(?=[\s/>])/;

const LABEL_TAG = /<label(?=[\s>])/;

const DARK_VARIANT = /dark:(?:bg|text|border)-/;

const TEXT_WHITE = /(?<![\w-])text-white(?![\w-])/;

const TAB_OR_CARD =
	/<(PageTabs|Tabs\.Content|TabPanel)(?=[\s>]|$)|<\/(?:PageTabs|Tabs\.Content|TabPanel)\s*>|<(?:Section)?Card(?:\.Root)?(?=[\s/>]|$)/g;

const RECORD_LIST = /<ul(?=[\s>])/g;

const CLASS_CONST = /\bconst\s+[\w$]+\s*(?::[^=]+)?=\s*(['"`])([^'"`]*)\1/;

const CHECKBOX_CONTROL = /<input(?=[\s/>])[^>]*\btype="checkbox"|<Checkbox(?=[\s/>])/;

// Form controls that count toward lonely-form; the single-boolean kinds are Checkbox, Switch, Select.
const TW_WORDS = new Set([
	'flex',
	'grid',
	'block',
	'inline',
	'hidden',
	'rounded',
	'border',
	'shadow',
	'truncate',
	'italic',
	'underline',
	'relative',
	'absolute',
	'sticky',
	'fixed',
	'container',
	'transition',
	'uppercase',
	'lowercase',
	'capitalize'
]);

const isTwToken = (tok) => TW_WORDS.has(tok) || /^[a-z]+(?:-[a-z0-9.%[\]/]+)+$/.test(tok);
const NATIVE_CONFIRM = 'native confirm/alert/prompt; use the themed confirmDialog';

// ui-literal: markup text and translatable attributes (not inside <script>/<style>)
function uiLiteral({ line, comment, code, add }) {
	if (comment || code || /<!--/.test(line)) return;
	const texts = [...line.matchAll(/>([^<>]*)</g)].map((m) =>
		stripExprs(m[1]).replace(/&[#\w]+;/g, '')
	);
	const named = [...line.matchAll(/\b(?:placeholder|title|aria-label)="([^"]*)"/g)].map((m) =>
		stripExprs(m[1])
	);
	if ([...texts, ...named].some((t) => /\p{L}/u.test(t)))
		add('ui-literal', 'hard-coded UI text in markup; move it to a message key (m.key())');
}

/** The rules of one line of a component. `f` is the file: its path, its lines, what was counted. */
const LINE_RULES = [
	function labelDash({ line, add }) {
		// label-dash: a minus glyph before a text reads as a dash
		if (/@lucide\/svelte\/icons\/(circle-)?minus'/.test(line))
			add('label-dash', 'no minus icon: it reads as a dash in front of the label');
	},
	function sharedParts({ line, f, add }) {
		// raw-table, raw-row-menu: one component draws every table and every row menu
		if (/components\/ui\/table\//.test(line) && !/\/(RecordTable|SortHead)\.svelte$/.test(f.path))
			add('raw-table', 'hand-written table; use RecordTable');
		if (/components\/ui\/dropdown-menu\//.test(line) && !/\/RowMenu(Item)?\.svelte$/.test(f.path))
			add('raw-row-menu', 'hand-written menu; use RowMenu and RowMenuItem');
	},
	function nativeConfirm({ line, comment, add }) {
		// script and markup
		if (!comment && CONFIRM_CALL.test(line)) add('confirm-native', NATIVE_CONFIRM);
	},
	function rawElement({ line, comment, allows, add }) {
		const raw = comment ? null : line.match(RAW_TAG);
		if (!raw) return;
		const hiddenInput =
			raw[1] === 'input' && /^<input\b[^>]*\btype=["']hidden["']/.test(line.slice(raw.index));
		if (!hiddenInput && !allows('raw-element'))
			add('raw-element', `raw <${raw[1]}> outside ui/; use the shadcn-svelte kit component`);
	},
	function sizes({ line, comment, add }) {
		if (comment) return;
		if (TINY_TEXT.test(line))
			add('tiny-text', 'text-[9|10|11px] is too small; use text-xs (12px) minimum');
		if (SMALL_CONTROL.test(line) && /<(Button|button)(?=[\s>/])/.test(line))
			add('small-control', 'h-6/h-7 on a button; touch targets are 36px minimum (h-9)');
	},
	function hintMisuse({ line, comment, f, add }) {
		const hints = comment ? [] : line.match(HINT_TAG) || [];
		if (hints.length && HINT_BAD_LINE.test(line))
			add(
				'hint-misuse',
				'<Hint> beside a Button or on a heading/table-header line; place it in the field description'
			);
		for (let k = 0; k < hints.length; k++)
			if (++f.hints === 4) add('hint-misuse', 'more than 3 <Hint> in one file');
	},
	function labels({ line, comment, allows, add }) {
		if (comment || !LABEL_TAG.test(line)) return;
		if (!allows('label-wrapper'))
			add(
				'label-wrapper',
				'raw <label>; use the kit field component (Input/Select/Checkbox with label prop)'
			);
		// checkbox-label: a checkbox wrapped in a raw label
		if (CHECKBOX_CONTROL.test(line) && !allows('checkbox-label'))
			add('checkbox-label', 'checkbox inside a raw <label>; use <Checkbox label=...> from the kit');
	},
	// record-table: a list of records drawn by hand as rows of a `div.divide-y` (the next thing
	// in it is an `{#each}`). A scrolling box of choices in a dialog is not a record list, and
	// neither are the rows of a settings group.
	function recordRows({ line, comment, i, f, allows, add }) {
		if (comment) return;
		for (const m of line.matchAll(/<div(?=[\s>])/g)) {
			const tag = tagAt(line, m.index);
			if (!/\bdivide-y\b/.test(tag) || /\boverflow-y-auto\b/.test(tag)) continue;
			let next = i + 1;
			while (next < f.lines.length && f.lines[next].trim() === '') next++;
			if (!/^\s*\{#each\b/.test(f.lines[next] ?? '')) continue;
			// a group of settings, one switch or row each, is not a list of records
			if (/^\s*<(SwitchRow|SettingRow)\b/.test(f.lines[next + 1] ?? '')) continue;
			if (!allows('record-table'))
				add('record-table', 'hand-built record list (div divide-y + each); use RecordTable');
		}
	},
	function recordList({ line, comment, allows, add }) {
		const lists = comment ? [] : [...line.matchAll(RECORD_LIST)];
		if (lists.some((m) => /\bdivide-y\b/.test(tagAt(line, m.index))) && !allows('record-table'))
			add(
				'record-table',
				'hand-built record list (ul divide-y); use ListRows/ListRow or DataTable'
			);
	},
	function classConst({ line, comment, code, add }) {
		const cc = code && !comment ? line.match(CLASS_CONST) : null;
		if (cc && cc[2].split(/\s+/).filter(isTwToken).length >= 2)
			add(
				'class-const',
				'local class-string constant; use a kit component or a variant prop instead'
			);
	},
	function colours({ line, comment, add }) {
		if (comment) return;
		if (DARK_VARIANT.test(line))
			add(
				'dark-variant',
				'dark: palette variant; use theme tokens (bg-background, text-foreground)'
			);
		if (TEXT_WHITE.test(line)) add('text-white', 'text-white; use text-primary-foreground');
	},
	uiLiteral,

	// page-tabs: count Cards outside Tabs.Content / TabPanel
	function pageTabs({ line, comment, f, add }) {
		if (comment || !f.isPage) return;
		for (const [tag] of line.matchAll(TAB_OR_CARD)) {
			if (tag.startsWith('</')) f.tabDepth = Math.max(0, f.tabDepth - 1);
			else if (!/^<(?:Section)?Card/.test(tag)) f.tabDepth++;
			else if (f.tabDepth === 0 && ++f.cards === 3)
				add(
					'page-tabs',
					'third Card on a page outside Tabs/TabPanel; group sections with Tabs (§4.1)'
				);
		}
	}
];

/** The parts of the kit come from its CLI, with English in them that a screen reader reads out. */
const KIT_RULES = [uiLiteral];

/** The findings of one file under src/. `path` is relative to the project root. */
export function checkSource(path, text) {
	const p = norm(path);
	const isSvelte = p.endsWith('.svelte');
	const rules = p.includes('/components/ui/') ? KIT_RULES : LINE_RULES;
	if (!isSvelte && rules === KIT_RULES) return [];
	if ((rules === LINE_RULES && isExempt(p)) || (!isSvelte && !/\.(ts|js)$/.test(p))) return [];

	const lines = text.split(/\r?\n/);
	const out = [];
	const add = (i, rule, message) => out.push({ path, line: i + 1, rule, message });
	if (!isSvelte) {
		lines.forEach((line, i) => {
			if (!isComment(line.trim()) && CONFIRM_CALL.test(line))
				add(i, 'confirm-native', NATIVE_CONFIRM);
		});
		return out;
	}

	const isPage = p.endsWith('/+page.svelte') || p === '+page.svelte';
	const f = { path: p, lines, isPage, hints: 0, cards: 0, tabDepth: 0 };
	let inBlock = false; // inside <script> or <style>
	lines.forEach((line, i) => {
		const opens = /<(script|style)\b/.test(line);
		const closes = /<\/(script|style)>/.test(line);
		const seen = {
			line,
			i,
			f,
			code: inBlock || opens,
			comment: isComment(line.trim()),
			allows: (rule) => allowed(lines, i, rule),
			add: (rule, message) => add(i, rule, message)
		};
		inBlock = inBlock ? !closes : opens && !closes;
		for (const rule of rules) rule(seen);
	});
	if (rules === LINE_RULES) checkBlocks(p, lines, add);
	return out;
}
