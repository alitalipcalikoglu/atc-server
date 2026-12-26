// UI rule lint for .svelte (and .ts/.js for confirm-native) under src/.
// Zero dependencies. Usage: node scripts/dup-check.mjs [rootDir]
// Exit 1 and one line per finding: path:line: rule: message
import { FAKE_BRANCHES } from './fake-branches.mjs';
import { LONG_FILES, LONG_LIMIT } from './long-files.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// Third-party shadcn-svelte components and generated paraglide output are exempt.
const EXEMPT = /(^|\/)src\/lib\/(components\/ui|paraglide)\//;

const norm = (p) => p.split(sep).join('/').replace(/\\/g, '/');
const isExempt = (p) => EXEMPT.test(norm(p));
const isComment = (t) => /^(\/\/|\/\*|\*|<!--)/.test(t);

function allowed(lines, i, rule) {
	const re = new RegExp(`dup-check:\\s*allow\\s+${rule}(?![\\w-])`);
	return re.test(lines[i]) || (i > 0 && re.test(lines[i - 1]));
}

// Opening tag text starting at `start`, up to its '>' outside braces.
function tagAt(s, start) {
	let depth = 0;
	let quote = null;
	for (let k = start; k < s.length; k++) {
		const c = s[k];
		if (quote) {
			if (c === quote) quote = null;
			continue;
		}
		if (c === '"' || c === "'") quote = c;
		else if (c === '{') depth++;
		else if (c === '}') depth--;
		else if (c === '>' && depth <= 0) return s.slice(start, k + 1);
	}
	return s.slice(start);
}

// Line ranges [start, end] (0-based, inclusive) of blocks opened by openRe and closed by closeRe.
function blockRanges(lines, openRe, closeRe) {
	const ranges = [];
	for (let i = 0; i < lines.length; i++) {
		if (!openRe.test(lines[i])) continue;
		let end = i;
		if (!/\/>\s*$/.test(lines[i])) {
			while (end < lines.length - 1 && !closeRe.test(lines[end])) end++;
		}
		ranges.push([i, end]);
		i = end;
	}
	return ranges;
}

// multi-primary: more than one primary button inside one <form> or <PageHeader>. A Button or a
// LoadingButton without `variant` is the primary one too: the check counted only a variant that
// was written out, so two plain buttons in one form passed (audit 2026-12-23).
function checkPrimaryBlocks(lines, openRe, closeRe, container, add) {
	for (const [s, e] of blockRanges(lines, openRe, closeRe)) {
		const text = lines.slice(s, e + 1).join('\n');
		let count = 0;
		for (const m of text.matchAll(/<(?:Loading)?Button(?=[\s>/])/g)) {
			const tag = tagAt(text, m.index);
			if (/\bvariant=/.test(tag) && !/\bvariant="(primary|default)"/.test(tag)) continue;
			const at = s + (text.slice(0, m.index).match(/\n/g) || []).length;
			// one of two branches of which a single one is drawn
			if (allowed(lines, at, 'multi-primary')) continue;
			count++;
			if (count === 2) {
				const lineNo = s + 1 + (text.slice(0, m.index).match(/\n/g) || []).length;
				add(
					lineNo - 1,
					'multi-primary',
					`more than one primary Button in <${container}>; keep one variant="primary" per ${container}`
				);
			}
		}
	}
}

// header-actions: the tools of a card header (`{#snippet tools()}` of SectionCard) are the
// standard icon components in the standard order: SearchField, RefreshButton, AddButton, then the
// record's verbs (HeaderIconButton, ServiceActionMenu, ConfirmForm/ConfirmButton with iconComponent).
// A text <Button>/<LoadingButton> or a confirm trigger without an icon in a header fails.
const HEADER_RANK = [
	[/^<SearchField\b/, 0],
	[/^<RefreshButton\b/, 1],
	[/^<AddButton\b/, 2],
	[/^<(HeaderIconButton|ServiceActionMenu|ConfirmForm|ConfirmButton)\b/, 3]
];
function checkHeaderActions(lines, openRe, closeRe, container, add) {
	for (const [s, e] of blockRanges(lines, openRe, closeRe)) {
		if (/\/>\s*$/.test(lines[s])) continue;
		const text = lines.slice(s, e + 1).join('\n');
		const lineOf = (idx) => s + (text.slice(0, idx).match(/\n/g) || []).length;
		if (allowed(lines, s, 'header-actions')) continue;
		let last = -1;
		for (const m of text.matchAll(/<[A-Z][\w.]*(?=[\s/>])/g)) {
			const tag = tagAt(text, m.index);
			if (/^<(Button|LoadingButton)\b/.test(tag)) {
				add(
					lineOf(m.index),
					'header-actions',
					`text button in <${container}>; header actions are HeaderIconButton/RefreshButton/AddButton`
				);
				continue;
			}
			if (/^<(ConfirmForm|ConfirmButton)\b/.test(tag) && !/\biconComponent=/.test(tag)) {
				add(
					lineOf(m.index),
					'header-actions',
					`confirm trigger without iconComponent in <${container}>; header actions are icons`
				);
			}
			const rank = HEADER_RANK.find(([re]) => re.test(tag))?.[1];
			if (rank === undefined) continue;
			if (rank < last) {
				add(
					lineOf(m.index),
					'header-actions',
					`header actions out of order in <${container}>; keep SearchField, RefreshButton, AddButton, then verbs`
				);
			}
			last = Math.max(last, rank);
		}
	}
}

// card-refresh: a card that lists records (RecordTable, DataTable, ListRows) or draws measurements
// (MetricChart, HistoryCharts) shows data the server changes, so its header offers RefreshButton
// (in the tools snippet, or `refresh` on the card).
function checkCardRefresh(lines, add) {
	for (const [s, e] of blockRanges(lines, /<SectionCard(?=[\s>]|$)/, /<\/SectionCard\s*>/)) {
		if (/\/>\s*$/.test(lines[s]) || allowed(lines, s, 'card-refresh')) continue;
		const text = lines.slice(s, e + 1).join('\n');
		if (!/<(RecordTable|DataTable|ListRows|MetricChart|HistoryCharts)(?=[\s>/])/.test(text))
			continue;
		if (/<RefreshButton(?=[\s>/])/.test(text)) continue;
		// tools={name}: the card's header is a snippet defined elsewhere in the file
		const named = /\btools=\{(\w+)\}/.exec(text)?.[1];
		const all = lines.join('\n');
		const at = named ? all.indexOf(`{#snippet ${named}()}`) : -1;
		if (at >= 0 && /<RefreshButton(?=[\s>/])/.test(all.slice(at, all.indexOf('{/snippet}', at))))
			continue;
		add(
			s,
			'card-refresh',
			'card with a record list or a chart but no RefreshButton in its header; add <RefreshButton scope=… /> to its tools'
		);
	}
}

// Parts of the page that exist once; the markup they replace fails everywhere else.
const SHARED_PARTS = [
	[
		/\buse:enhance(?!=\{[\w.]+\.enhance\})/,
		'raw-submit',
		'FormSubmit or PageSubmit from #lib/form-submit.svelte.js',
		['ConfirmForm', 'SecondFactorForm', 'ThemeToggle']
	],
	[/<Card\.Header(?=[\s>]|$)/, 'raw-card', 'SectionCard', ['SectionCard', 'AuthCard']],
	[/<Tabs\.Root(?=[\s>]|$)/, 'raw-tabs', 'PageTabs', ['PageTabs']],
	[
		/\blocalizeHref\(|\bresolve\(['"`]\/(?!api\/)|<(?!link\b)[\w.]+[^>]*\bhref="\/|^\s*href="\/|\bgoto\(['"`]\//,
		'app-link',
		'href() from #lib/href.js',
		[]
	],
	[
		/<Switch(?=[\s>]|$)/,
		'raw-switch',
		'SwitchRow, SwitchField or SwitchControl',
		['SwitchControl']
	],
	[/\bpostAction\(/, 'raw-action', 'RowActions from #lib/row-actions.svelte.js', []],
	[
		/\bm\.filter_empty_title\(/,
		'raw-filter',
		'`query` and `match` of RecordTable',
		['RecordTable']
	],
	[/<Alert\.Root(?=[\s>]|$)/, 'raw-alert', 'Notice or FormError', ['Notice', 'FormError']],
	[/<(?:p|span|div)\b[^>]*\sclass="text-sm text-muted-foreground"/, 'raw-muted', 'Muted', []],
	[/\bactionUrl\(page\.url\.search\b/, 'raw-action-url', 'act() from #lib/action-url.js', []],
	// a dialog closes itself: without the way back it never opens a second time
	[/(?:^|\s)open=\{/, 'one-way-open', 'bind:open={() => …, (v) => …}', []]
];
function checkSharedParts(relPath, lines, add) {
	const name = relPath.split('/').pop().replace('.svelte', '');
	for (const [re, rule, use, owners] of SHARED_PARTS) {
		if (owners.includes(name)) continue;
		lines.forEach((line, i) => {
			if (re.test(line) && !isComment(line.trim()) && !allowed(lines, i, rule))
				add(i, rule, `hand-written ${rule.replace(/^raw-/, '')}; use ${use}`);
		});
	}
}

// field-row: a button bottom-aligned beside a field that has help/error text lines up with that text,
// not with the input. The field's `action` snippet puts the button in the input's own row.
function checkFieldRows(lines, add) {
	lines.forEach((line, i) => {
		const open = /^(\s*)<div\b[^>]*\bitems-(?:end|center|baseline)\b/.exec(line);
		if (!open) return;
		let end = i + 1;
		while (end < lines.length && lines[end] !== `${open[1]}</div>`) end++;
		const text = lines.slice(i, end).join('\n');
		const field = [...text.matchAll(/<\w*(?:Field|Input)\b/g)].some((m) =>
			/\b(?:help|error)=/.test(tagAt(text, m.index))
		);
		if (
			field &&
			/<\w*Button\b/.test(text.replace(/\{#snippet action\(\)\}[\s\S]*?\{\/snippet\}/g, ''))
		)
			add(
				i,
				'field-row',
				"button beside a field with help/error; pass it as the field's `action` snippet"
			);
	});
}

// lonely-form: a <form> whose only control is one Checkbox/Switch/Select, plus a submit Button.
// Single-boolean settings must be Toggles that apply on change, not a form.
function checkLonelyForms(lines, add) {
	for (const [s, e] of blockRanges(lines, /<form(?=[\s>])/, /<\/form\s*>/)) {
		const text = lines.slice(s, e + 1).join('\n');
		const controls = [];
		for (const m of text.matchAll(FORM_CONTROL)) {
			if (m[1] === 'input' && /\btype="hidden"/.test(tagAt(text, m.index))) continue;
			controls.push(m[1]);
		}
		if (controls.length !== 1 || !['Checkbox', 'Switch', 'Select'].includes(controls[0])) continue;
		const hasSubmit = [...text.matchAll(/<Button(?=[\s>/])/g)].some(
			(m) => !/\btype="button"/.test(tagAt(text, m.index))
		);
		if (hasSubmit) {
			add(
				s,
				'lonely-form',
				`form whose only control is a single ${controls[0]} with a submit Button; make it a Toggle that applies on change`
			);
		}
	}
}

// Removes {...} expressions, including nested braces, so only literal text is left.
function stripExprs(s) {
	let prev;
	do {
		prev = s;
		s = s.replace(/\{[^{}]*\}/g, '');
	} while (s !== prev);
	return s;
}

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
const CHECKBOX_LABEL = /<label(?=[\s>])/;
const CHECKBOX_CONTROL = /<input(?=[\s/>])[^>]*\btype="checkbox"|<Checkbox(?=[\s/>])/;
// Form controls that count toward lonely-form; the single-boolean kinds are Checkbox, Switch, Select.
const FORM_CONTROL =
	/<(Input|NumberInput|SecretInput|TextField|NumberField|SelectField|Textarea|Select|Checkbox|CheckboxGroup|Switch|Toggle|SegmentedControl|CopyField|input|select|textarea)(?=[\s/>])/g;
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

// Returns findings for one file. `path` is the path relative to the project root.
export function checkSource(path, text) {
	const p = norm(path);
	if (isExempt(p)) return [];
	const isSvelte = p.endsWith('.svelte');
	if (!isSvelte && !/\.(ts|js)$/.test(p)) return [];

	const lines = text.split(/\r?\n/);
	const out = [];
	const add = (i, rule, message) => out.push({ path, line: i + 1, rule, message });

	if (!isSvelte) {
		lines.forEach((line, i) => {
			if (!isComment(line.trim()) && CONFIRM_CALL.test(line)) {
				add(i, 'confirm-native', 'native confirm/alert/prompt; use the themed confirmDialog');
			}
		});
		return out;
	}

	let inBlock = false; // inside <script> or <style>
	let hintTotal = 0;
	let cards = 0;
	let tabDepth = 0;
	const isPage = p.endsWith('/+page.svelte') || p === '+page.svelte';

	lines.forEach((line, i) => {
		const t = line.trim();
		const opensBlock = /<(script|style)\b/.test(line);
		const closesBlock = /<\/(script|style)>/.test(line);
		const codeLine = inBlock || opensBlock;
		if (inBlock) {
			if (closesBlock) inBlock = false;
		} else if (opensBlock && !closesBlock) {
			inBlock = true;
		}
		const scan = !isComment(t);

		// label-dash: a minus glyph before a text reads as a dash
		if (/@lucide\/svelte\/icons\/(circle-)?minus'/.test(line))
			add(i, 'label-dash', 'no minus icon: it reads as a dash in front of the label');
		// raw-table, raw-row-menu: one component draws every table and every row menu
		if (/components\/ui\/table\//.test(line) && !/\/(RecordTable|SortHead)\.svelte$/.test(p))
			add(i, 'raw-table', 'hand-written table; use RecordTable');
		if (/components\/ui\/dropdown-menu\//.test(line) && !/\/RowMenu(Item)?\.svelte$/.test(p))
			add(i, 'raw-row-menu', 'hand-written menu; use RowMenu and RowMenuItem');
		// confirm-native (script and markup)
		if (scan && CONFIRM_CALL.test(line)) {
			add(i, 'confirm-native', 'native confirm/alert/prompt; use the themed confirmDialog');
		}
		if (!scan) return;

		// raw-element
		const raw = line.match(RAW_TAG);
		if (raw) {
			const hiddenInput =
				raw[1] === 'input' && /^<input\b[^>]*\btype=["']hidden["']/.test(line.slice(raw.index));
			if (!hiddenInput && !allowed(lines, i, 'raw-element')) {
				add(i, 'raw-element', `raw <${raw[1]}> outside ui/; use the shadcn-svelte kit component`);
			}
		}

		if (TINY_TEXT.test(line))
			add(i, 'tiny-text', 'text-[9|10|11px] is too small; use text-xs (12px) minimum');
		if (SMALL_CONTROL.test(line) && /<(Button|button)(?=[\s>/])/.test(line)) {
			add(i, 'small-control', 'h-6/h-7 on a button; touch targets are 36px minimum (h-9)');
		}

		// hint-misuse
		const hints = line.match(HINT_TAG) || [];
		if (hints.length) {
			if (HINT_BAD_LINE.test(line)) {
				add(
					i,
					'hint-misuse',
					'<Hint> beside a Button or on a heading/table-header line; place it in the field description'
				);
			}
			for (let k = 0; k < hints.length; k++) {
				hintTotal++;
				if (hintTotal === 4) add(i, 'hint-misuse', 'more than 3 <Hint> in one file');
			}
		}

		// label-wrapper
		if (LABEL_TAG.test(line) && !allowed(lines, i, 'label-wrapper')) {
			add(
				i,
				'label-wrapper',
				'raw <label>; use the kit field component (Input/Select/Checkbox with label prop)'
			);
		}

		// record-table: a list of records drawn by hand as rows of a `div.divide-y` (the next thing
		// in it is an `{#each}`). A scrolling box of choices in a dialog is not a record list, and
		// neither are the rows of a settings group.
		for (const m of line.matchAll(/<div(?=[\s>])/g)) {
			const tag = tagAt(line, m.index);
			if (!/\bdivide-y\b/.test(tag) || /\boverflow-y-auto\b/.test(tag)) continue;
			let next = i + 1;
			while (next < lines.length && lines[next].trim() === '') next++;
			if (!/^\s*\{#each\b/.test(lines[next] ?? '')) continue;
			// a group of settings, one switch or row each, is not a list of records
			if (/^\s*<(SwitchRow|SettingRow)\b/.test(lines[next + 1] ?? '')) continue;
			if (allowed(lines, i, 'record-table')) continue;
			add(i, 'record-table', 'hand-built record list (div divide-y + each); use RecordTable');
		}
		// record-table: hand-built record list (ul with divide-y)
		for (const m of line.matchAll(RECORD_LIST)) {
			if (/\bdivide-y\b/.test(tagAt(line, m.index)) && !allowed(lines, i, 'record-table')) {
				add(
					i,
					'record-table',
					'hand-built record list (ul divide-y); use ListRows/ListRow or DataTable'
				);
				break;
			}
		}

		// class-const: a local Tailwind class string in <script>
		if (codeLine) {
			const cc = line.match(CLASS_CONST);
			if (cc && cc[2].split(/\s+/).filter(isTwToken).length >= 2) {
				add(
					i,
					'class-const',
					'local class-string constant; use a kit component or a variant prop instead'
				);
			}
		}

		// checkbox-label: a checkbox wrapped in a raw label
		if (
			CHECKBOX_LABEL.test(line) &&
			CHECKBOX_CONTROL.test(line) &&
			!allowed(lines, i, 'checkbox-label')
		) {
			add(
				i,
				'checkbox-label',
				'checkbox inside a raw <label>; use <Checkbox label=...> from the kit'
			);
		}

		// dark-variant and text-white
		if (DARK_VARIANT.test(line))
			add(
				i,
				'dark-variant',
				'dark: palette variant; use theme tokens (bg-background, text-foreground)'
			);
		if (TEXT_WHITE.test(line)) add(i, 'text-white', 'text-white; use text-primary-foreground');

		// ui-literal: markup text and translatable attributes (not inside <script>/<style>)
		if (!codeLine && !/<!--/.test(line)) {
			let hit = false;
			for (const m of line.matchAll(/>([^<>]*)</g)) {
				const cleaned = stripExprs(m[1]).replace(/&[#\w]+;/g, '');
				if (/\p{L}/u.test(cleaned)) {
					hit = true;
					break;
				}
			}
			if (!hit) {
				for (const m of line.matchAll(/\b(placeholder|title|aria-label)="([^"]*)"/g)) {
					if (/\p{L}/u.test(stripExprs(m[2]))) {
						hit = true;
						break;
					}
				}
			}
			if (hit)
				add(i, 'ui-literal', 'hard-coded UI text in markup; move it to a message key (m.key())');
		}

		// page-tabs: count Cards outside Tabs.Content / TabPanel
		if (isPage) {
			for (const m of line.matchAll(TAB_OR_CARD)) {
				if (m[0].startsWith('</')) {
					tabDepth = Math.max(0, tabDepth - 1);
				} else if (/^<(?:Section)?Card/.test(m[0])) {
					if (tabDepth === 0) {
						cards++;
						if (cards === 3)
							add(
								i,
								'page-tabs',
								'third Card on a page outside Tabs/TabPanel; group sections with Tabs (§4.1)'
							);
					}
				} else {
					tabDepth++;
				}
			}
		}
	});

	checkFieldRows(lines, add);
	checkPrimaryBlocks(lines, /<form(?=[\s>])/, /<\/form\s*>/, 'form', add);
	checkPrimaryBlocks(lines, /<PageHeader(?=[\s>/])/, /<\/PageHeader\s*>/, 'PageHeader', add);
	checkLonelyForms(lines, add);
	if (isSvelte) checkCardRefresh(lines, add);
	checkHeaderActions(lines, /\{#snippet \w*[tT]ools\(\)\}/, /\{\/snippet\}/, 'tools', add);
	if (isSvelte) checkSharedParts(p, lines, add);

	return out;
}

function walk(rootDir, dir, files) {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		const full = join(dir, e.name);
		if (e.isDirectory()) {
			if (!isExempt(relative(rootDir, full) + '/')) walk(rootDir, full, files);
		} else if (e.isFile() && /\.(svelte|ts|js)$/.test(e.name)) {
			files.push(full);
		}
	}
}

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

// os-specific: one distribution's programs, files and names belong to agent/src/os (the agent asks
// platform()), and no text of the panel names a distribution.
const OS_WORDS =
	/'(?:apt|apt-get|apt-cache|apt-config|apt-mark|dpkg|dpkg-query|ufw|unattended-upgrades?|locale-gen|dnf|yum|rpm|firewall-cmd|zypper|pacman|apk)'|\/etc\/(?:apt|yum\.repos\.d|default\/locale|locale\.conf|sysconfig)\b|\/var\/(?:lib|log)\/(?:apt|dpkg|unattended-upgrades)\b|\/usr\/share\/(?:distro-info|i18n)\b|\b(?:ubuntu|debian|fedora|rhel|centos|rocky|alpine)\b/i;
export function checkOsWords(path, text) {
	const p = norm(path);
	if (!p.startsWith('agent/src/') || p.startsWith('agent/src/os/') || /\.test\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		OS_WORDS.test(line) && !isComment(line.trim()) && !allowed(lines, i, 'os-specific')
			? [
					{
						path,
						line: i + 1,
						rule: 'os-specific',
						message: 'belongs to one operating system; ask platform() and put it in agent/src/os'
					}
				]
			: []
	);
}

// loose-rename: a file of the server written beside itself and renamed into place by hand is whole
// after a crash of the agent, not after a power cut; writeDurable (agent/src/os/system-file.ts)
// forces the content and the folder to the disk as well.
const LOOSE_RENAME = /\brename\(\s*(?:tmp\b|`[^`]*\.(?:tmp|new)`)/;
export function checkDurableWrites(path, text) {
	const p = norm(path);
	if (!p.startsWith('agent/src/') || p === 'agent/src/os/system-file.ts' || /\.test\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		LOOSE_RENAME.test(line) && !isComment(line.trim()) && !allowed(lines, i, 'loose-rename')
			? [
					{
						path,
						line: i + 1,
						rule: 'loose-rename',
						message:
							'a temporary file renamed into place by hand; use writeDurable (os/system-file.ts)'
					}
				]
			: []
	);
}

// partial-agent: a real test that runs the agent's operations loads all of them. One that named the
// files it needed lost an operation when a file was parted, and only the long run in CI said so.
const PARTIAL_AGENT = /^\s*(?:await )?import[ (]'[./]*\/agent\/src\/ops\/(?!all\.)[\w-]+\.[jt]s'/;
export function checkWholeAgent(path, text) {
	if (!norm(path).startsWith('e2e-real/')) return [];
	return text.split(/\r?\n/).flatMap((line, i) =>
		PARTIAL_AGENT.test(line)
			? [
					{
						path,
						line: i + 1,
						rule: 'partial-agent',
						message: "a few of the agent's operations; import ../agent/src/ops/all.js"
					}
				]
			: []
	);
}

// test-twin: a helper written out in two files of the browser tests belongs to e2e/fixtures.ts: sixteen
// files had their own `project` and `expectNoOverflow` (quality review 2026-12-26).
const TEST_HELPER =
	/^(?:async )?(?:function (\w+)\([\s\S]*?\n}|const (\w+) = (?:async )?\([^\n]*=>[\s\S]*?;)$/gm;
export function checkTestTwins(files) {
	const seen = new Map();
	const out = [];
	for (const [path, text] of files) {
		if (!/^e2e\/[^/]+\.ts$/.test(path)) continue;
		const plain = text.replaceAll(/^export /gm, '');
		for (const m of plain.matchAll(TEST_HELPER)) {
			const name = m[1] ?? m[2];
			const body = m[0].replaceAll(/\s+/g, ' ');
			const first = seen.get(body);
			if (!first) seen.set(body, path);
			else if (first !== path)
				out.push({
					path,
					line: plain.slice(0, m.index).split('\n').length,
					rule: 'test-twin',
					message: `${name} is written out in ${first} too; share it through e2e/fixtures.ts`
				});
		}
	}
	return out;
}

// bare-poll: a page that asks the server again after a while does so through src/lib/visible.ts
// (everyVisible, laterVisible): a bare timer goes on asking from a tab nobody looks at.
const BARE_POLL = /\bset(?:Timeout|Interval)\(.*\b(?:invalidate(?:All)?|poll)\(/;
export function checkBarePolls(path, text) {
	const p = norm(path);
	if (!/^src\/(?:lib|routes)\//.test(p) || /^src\/lib\/server\//.test(p)) return [];
	if (/\.(?:spec|server)\.ts$/.test(p) || p === 'src/lib/visible.ts') return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		BARE_POLL.test(line) && !isComment(line.trim()) && !allowed(lines, i, 'bare-poll')
			? [
					{
						path,
						line: i + 1,
						rule: 'bare-poll',
						message:
							'a timer that asks the server again; use everyVisible or laterVisible (visible.ts)'
					}
				]
			: []
	);
}

// own-lookup: the panel resolves names in one place (src/lib/server/platform/names.ts: a limit, a bounded
// number at a time, shared questions) and asks other servers through safeFetch (an allowlist, a
// body limit). A `dns.lookup` or a bare `fetch` of the server anywhere else has neither.
const OWN_DNS = /from\s+['"](?:node:)?dns(?:\/promises)?['"]/;
const OWN_FETCH = /(?<![\w.$])fetch\(\s*(?:['"`]https?:|new URL\()/;
const LOOKUP_HOMES = new Set([
	'src/lib/server/platform/names.ts',
	'src/lib/server/notify/safe-fetch.ts'
]);
export function checkOwnLookups(path, text) {
	const p = norm(path);
	if (!/^src\/(?:lib\/server\/|hooks\.server\.ts$|routes\/.*[.+]server\.ts$)/.test(p)) return [];
	if (LOOKUP_HOMES.has(p) || /\.spec\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		(OWN_DNS.test(line) || OWN_FETCH.test(line)) &&
		!isComment(line.trim()) &&
		!allowed(lines, i, 'own-lookup')
			? [
					{
						path,
						line: i + 1,
						rule: 'own-lookup',
						message:
							'a name resolved or a server asked on its own; use resolveName (names.ts) or safeFetch'
					}
				]
			: []
	);
}

// early-load: the libraries of what few servers ever do are loaded when first used, with
// `await import(...)`: imported at the top of a module they were in the panel's memory from its
// start on, for good (audit 2026-12-23). A type-only import loads nothing.
const LATE_LIBRARIES = ['acme-client', 'nodemailer', 'web-push'];
const EARLY_LOAD = new RegExp(
	`^\\s*import\\s+(?!type\\b)[^;]*from\\s+['"](?:${LATE_LIBRARIES.join('|')})['"]`
);
export function checkEarlyLoads(path, text) {
	const p = norm(path);
	if (!/^src\//.test(p) || /\.spec\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		EARLY_LOAD.test(line) && !allowed(lines, i, 'early-load')
			? [
					{
						path,
						line: i + 1,
						rule: 'early-load',
						message: 'a library few servers use is loaded with the panel; use await import(...)'
					}
				]
			: []
	);
}

// op-table: what a page imports is sent to the browser. The agent's op table (and the schema
// library with it) is the server's: a page takes types from it, never a value. One constant taken
// from there brought the whole table into three pages (audit 2026-12-23).
const OP_TABLE_IMPORT = /^\s*import\s+(?!type\b)[^;]*from\s+['"]#lib\/shared\/agent\/[^'"]*['"]/;
export function checkOpTable(path, text) {
	const p = norm(path);
	if (!/^src\//.test(p) || /\.spec\.ts$/.test(p)) return [];
	if (/^src\/lib\/(server|shared)\//.test(p) || /(\.server\.ts|\/\+server\.ts)$/.test(p)) return [];
	if (/^src\/(hooks\.server\.ts|routes\/api\/)/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		// `import { type A, type B }` loads nothing either
		OP_TABLE_IMPORT.test(line) &&
		!/^\s*import\s+\{(\s*type\s+\w+\s*,?)+\}/.test(line) &&
		!allowed(lines, i, 'op-table')
			? [
					{
						path,
						line: i + 1,
						rule: 'op-table',
						message:
							"a value from the agent's op table goes to the browser with the whole table; import only types, keep constants in a module of their own"
					}
				]
			: []
	);
}

// record-key: the page of one record (a route with a [parameter]) wraps its parts in {#key}. Going
// from one record to another on the same route keeps the components: a chart went on showing the
// app before, a form its text (audit 2026-12-23). With the key they start over.
export function checkRecordKey(path, text) {
	const p = norm(path);
	if (!/^src\/routes\/.*\[[^\]/]+\]\/\+page\.svelte$/.test(p)) return [];
	if (/\{#key\s/.test(text) || /dup-check-allow record-key/.test(text)) return [];
	return [
		{
			path,
			line: 1,
			rule: 'record-key',
			message: "a record's page keeps the parts of the record before; wrap them in {#key id}"
		}
	];
}

// lost-doc: two doc comments in a row. Something was put between a comment and what it describes, and
// the first now stands over a stranger (quality review 2026-12-26: 36 of them).
export function checkLostDocs(path, text) {
	if (!/\.(ts|js|mjs|svelte)$/.test(path)) return [];
	const out = [];
	for (const m of text.matchAll(/^[ \t]*\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*(?=\/\*\*)/gm))
		// types written in a comment describe nothing below them
		if (!/@(?:typedef|import)\b/.test(m[0]))
			out.push({
				path,
				line: text.slice(0, m.index).split('\n').length,
				rule: 'lost-doc',
				message: 'a doc comment over another one; move it to what it describes'
			});
	return out;
}

// long-file: a file grows past the limit only with a reason beside it (scripts/long-files.mjs): five of
// them had passed a thousand lines without anybody deciding it (quality review 2026-12-26).
export function checkLongFiles(files, reasons = LONG_FILES, limit = LONG_LIMIT) {
	const out = [];
	const add = (path, message) => out.push({ path, line: 1, rule: 'long-file', message });
	for (const [path, text] of files) {
		if (/\.(test|spec|e2e)\.(ts|mjs)$|^e2e|\.html$/.test(path)) continue;
		const lines = text.split('\n').length - 1;
		if (lines > limit && !reasons[path])
			add(path, `${lines} lines; part it by topic, or say in scripts/long-files.mjs why it is one`);
		if (lines <= limit && reasons[path])
			add(path, 'no longer long; take its line out of scripts/long-files.mjs');
	}
	for (const path of Object.keys(reasons))
		if (!files.has(path)) add(path, 'not there; take its line out of scripts/long-files.mjs');
	return out;
}

// fake-branch: the panel's code does not ask whether a browser test runs it: a branch for the tests is
// code no test runs. 60 files had 150 of them (quality review 2026-12-26). What has to stay is counted
// in scripts/fake-branches.mjs, and the count only goes down.
export function checkFakeBranches(files, allowed = FAKE_BRANCHES) {
	const out = [];
	const add = (path, message) => out.push({ path, line: 1, rule: 'fake-branch', message });
	for (const [path, text] of files) {
		if (!/^src\/.*\.(ts|svelte)$/.test(path) || /\.spec\.ts$|server\/fake\.ts$/.test(path))
			continue;
		const code = text.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '');
		const n = [...code.matchAll(/\bfake\(\)/g)].length;
		const may = allowed[path]?.[0] ?? 0;
		if (n > may)
			add(
				path,
				`${n} branches for the browser tests, ${may} allowed; call the agent and let a stand-in answer (agent/stand-ins.ts)`
			);
		if (n < may) add(path, `${n} branches are left; lower the figure in scripts/fake-branches.mjs`);
	}
	for (const path of Object.keys(allowed))
		if (!files.has(path)) add(path, 'not there; take its line out of scripts/fake-branches.mjs');
	return out;
}

// danger-direct: the click of a DangerIconButton only opens the confirm (it sets a state). The
// component leaves the question to its caller, and one caller sent the removal from the click
// itself (audit 2026-12-23). An action that asks by itself is a ConfirmButton with an icon.
export function checkDangerDirect(path, text) {
	if (!path.endsWith('.svelte')) return [];
	const out = [];
	const lines = text.split('\n');
	for (const m of text.matchAll(/<DangerIconButton(?=[\s>/])/g)) {
		const tag = tagAt(text, m.index);
		const at = tag.indexOf('onclick={');
		if (at < 0) continue;
		const handler = tag.slice(at + 'onclick='.length);
		// `() => (state = …)` or `() => { state = …; }` with nothing called
		if (/^\{\s*\(\)\s*=>\s*[({]\s*[\w.]+\s*=(?!=)/.test(handler)) continue;
		// a dialog of its own hands the question to the page that opened it, and says so
		if (allowed(lines, text.slice(0, m.index).split('\n').length - 1, 'danger-direct')) continue;
		const line = text.slice(0, m.index + at).split('\n').length;
		out.push({
			path,
			line,
			rule: 'danger-direct',
			message:
				'a DangerIconButton acts from the click itself; open a confirm (set a state) or use ConfirmButton with an icon'
		});
	}
	return out;
}

// search-address: the search of a list is kept in the address. `SearchField` writes what is typed
// as `q`; the list has to start from it (`addressQuery()`), or a reload shows a filtered address
// over an unfiltered list. `address={false}`: a dialog, or a search the server runs (UrlSearch).
export function checkSearchAddress(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.endsWith('components/app/SearchField.svelte')) return [];
	const out = [];
	for (const m of text.matchAll(/<SearchField(?=[\s>/])/g)) {
		if (/\baddress=\{false\}/.test(tagAt(text, m.index))) continue;
		if (/\baddressQuery\(\)/.test(text)) continue;
		out.push({
			path,
			line: text.slice(0, m.index).split('\n').length,
			rule: 'search-address',
			message:
				'the search box writes `q` into the address but the list does not start from it; use $state(addressQuery()), or address={false} in a dialog'
		});
	}
	return out;
}

// tab-cards: a tab shows one category. Its groups of settings may be several cards, but more than
// TAB_CARDS_MAX in one view is a long scroll of unrelated things (Server › Settings was seven):
// such a tab is split into views (`PageTabs` with `?view=`), which this check then leaves alone.
export const TAB_CARDS_MAX = 6;
export function checkTabCards(path, text) {
	const p = norm(path);
	if (!/^src\/routes\/.*Tab\.svelte$/.test(p) || /<PageTabs(?=[\s>])/.test(text)) return [];
	const cards = [...text.matchAll(/^\s*<(?:[A-Z][A-Za-z]*Card)(?=[\s>/])/gm)];
	if (cards.length <= TAB_CARDS_MAX) return [];
	const over = cards[TAB_CARDS_MAX];
	return [
		{
			path,
			line: text.slice(0, over.index).split('\n').length,
			rule: 'tab-cards',
			message: `more than ${TAB_CARDS_MAX} cards in one tab; split the tab into views (PageTabs with ?view=)`
		}
	];
}

// unnamed-field: a text field drawn without the field components has a visible label of its own
// (`id` with a `Label for`). A field named only by `aria-label` or by its placeholder has no name
// a sighted user can read once something is typed.
export function checkUnnamedField(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.includes('/components/ui/')) return [];
	const out = [];
	for (const m of text.matchAll(/<(?:Input|Textarea)(?=[\s>/])/g)) {
		const tag = tagAt(text, m.index);
		const named = /(?:\s|^)(?:id=|\{id\}|aria-labelledby=|\{\.\.\.)/.test(tag);
		if (named && /<Label(?=[\s>])/.test(text)) continue;
		// the search box of a list of choices: the window or the field it opens from names it
		if (/dup-check:\s*allow\s+unnamed-field[^\n]*\n\s*$/.test(text.slice(0, m.index))) continue;
		out.push({
			path,
			line: text.slice(0, m.index).split('\n').length,
			rule: 'unnamed-field',
			message:
				'a text field without a visible label (aria-label or placeholder only); use a field component, or id with <Label for>'
		});
	}
	return out;
}

// remove-checkbox: removing or resetting something is an action of its own (a danger-outline button
// with a confirm), never a checkbox ticked beside Save. Inside a window that itself asks about a
// removal (`danger`), a checkbox is a choice of that removal ("the home folder too").
const REMOVE_NAME = /\bname="(?:remove|delete|clear|reset|drop|purge)[A-Z_-]?\w*"/;
export function checkRemoveCheckbox(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.includes('/components/ui/')) return [];
	const out = [];
	for (const m of text.matchAll(/<(?:Checkbox|Switch|input)(?=[\s>/])/g)) {
		const tag = tagAt(text, m.index);
		if (!REMOVE_NAME.test(tag)) continue;
		if (/^<input/.test(tag) && !/\btype="checkbox"/.test(tag)) continue;
		const before = text.slice(0, m.index);
		// the form or window it is in: the last one opened and not closed again
		let holder = '';
		for (const open of before.matchAll(/<(FormDialog|form)(?=[\s>])/g)) {
			if (!before.slice(open.index).includes(`</${open[1]}`)) holder = tagAt(text, open.index);
		}
		if (/\sdanger(?=[\s>=/])/.test(holder)) continue;
		if (/dup-check:\s*allow\s+remove-checkbox[^\n]*\n\s*$/.test(before)) continue;
		out.push({
			path,
			line: before.split('\n').length,
			rule: 'remove-checkbox',
			message:
				'a checkbox that removes or resets beside a save; make it a danger-outline button with a confirm'
		});
	}
	return out;
}

// solid-danger: white text on `bg-destructive` cannot be read in the dark theme, where that red is
// a light text colour. A solid red surface is `bg-danger-solid`.
export function checkSolidDanger(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.includes('/components/ui/')) return [];
	const out = [];
	text.split('\n').forEach((line, i) => {
		if (/\bbg-destructive(?![\w/-])/.test(line) && /\btext-on-accent\b/.test(line))
			out.push({
				path,
				line: i + 1,
				rule: 'solid-danger',
				message: 'white text on bg-destructive is unreadable in the dark theme; use bg-danger-solid'
			});
	});
	return out;
}

// palette-tone: colours come from the theme's tokens, which have a dark mapping. A numbered tone of
// the stock palette (`text-red-500`, `bg-slate-100`) has none and stays the same in the dark theme.
const PALETTE_TONE =
	/\b(?:text|bg|border|ring|fill|stroke|from|to|via|divide|outline|decoration)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;
export function checkPaletteTone(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.includes('/components/ui/')) return [];
	const out = [];
	text.split('\n').forEach((line, i) => {
		const m = PALETTE_TONE.exec(line);
		if (!m || /dup-check:\s*allow\s+palette-tone/.test(line)) return;
		out.push({
			path,
			line: i + 1,
			rule: 'palette-tone',
			message: `${m[0]}: a tone of the stock palette has no dark mapping; use a theme token`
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
const wordAlone = (word) => new RegExp(`(?<![\\p{L}\\d/.:_-])${word}(?![\\p{L}\\d/.:_-])`, 'u');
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
			const alone = new RegExp(`(?<![\\p{L}\\d/.:_-])${word}(?![\\p{L}\\d/.:_-])`, 'u');
			if (proseOf(value).some((text) => alone.test(text)))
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

// notice-literal: what a notification or a channel's reason says is a message (say('id')), shown in
// the reader's language; a sentence written there stays in one language.
const NOTICE_LITERAL = /\b(?:title|body|error):\s*(['"`])((?:(?!\1).)*)\1/g;
export function checkNoticeText(path, text) {
	const p = norm(path);
	if (!/^src\/lib\/server\/(?:notify\/|uptime\.ts$)/.test(p) || /\.spec\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		[...line.matchAll(NOTICE_LITERAL)]
			// two words in a row of fixed text: "HTTP ${status}" and codes pass
			.filter((m) => /\p{L}{2,} \p{L}{2,}/u.test(m[2].replace(/\$\{[^}]*\}/g, '#')))
			.filter(() => !isComment(line.trim()) && !allowed(lines, i, 'notice-literal'))
			.map(() => ({
				path,
				line: i + 1,
				rule: 'notice-literal',
				message: "hard-coded notification text; add a message and use say('id')"
			}))
	);
}

// cookie-options: every cookie is written and removed through src/lib/server/auth/cookies.ts, where
// its Secure flag follows SESSION_SECURE. A call anywhere else names its own options or none, and
// SvelteKit then marks the cookie Secure: on a panel that runs on plain http the browser ignores the
// line, a removal too. A cookie the browser's own script writes cannot follow the setting at all.
export function checkCookies(path, text) {
	const p = norm(path);
	if (!p.startsWith('src/') || p === 'src/lib/server/auth/cookies.ts' || /\.spec\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		/\bcookies\.(?:set|delete)\(|\bdocument\.cookie\s*=/.test(line) &&
		!isComment(line.trim()) &&
		!allowed(lines, i, 'cookie-options')
			? [
					{
						path,
						line: i + 1,
						rule: 'cookie-options',
						message:
							'write and remove cookies with setCookie/setReadableCookie/dropCookie (auth/cookies.ts)'
					}
				]
			: []
	);
}

/**
 * The index after the bracket that closes the one at `open`. Text in quotes and patterns between
 * slashes are passed over: a bracket in `'a)'` or in `/\)/` closes nothing.
 */
function closing(text, open) {
	let depth = 0;
	let quote = null;
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === '\\') i++;
			else if (quote === '/' && c === '[') i = text.indexOf(']', i + 1);
			else if (c === quote) quote = null;
			if (i < 0) return -1;
		} else if (c === "'" || c === '"' || c === '`') quote = c;
		// a slash where a value begins opens a pattern; anywhere else it divides
		else if (c === '/' && /[(,=:[!&|?{};]\s*$/.test(text.slice(Math.max(0, i - 40), i)))
			quote = '/';
		else if (c === '(') depth++;
		else if (c === ')' && --depth === 0) return i + 1;
	}
	return -1;
}

// strict-input: what a request brings to an API route (its query, its body) is read through a schema
// that refuses a field it does not know (§6); `z.object({…})` alone passes it over in silence.
export function checkLooseSchemas(path, text) {
	const p = norm(path);
	if (!/^src\/routes\/api\/.*\+server\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	const out = [];
	for (const m of text.matchAll(/\bz\s*\.object\(/g)) {
		const end = closing(text, m.index + m[0].length - 1);
		if (end > 0 && /^\s*\.strict\(\)/.test(text.slice(end))) continue;
		const i = text.slice(0, m.index).split('\n').length - 1;
		if (isComment(lines[i].trim()) || allowed(lines, i, 'strict-input')) continue;
		out.push({
			path,
			line: i + 1,
			rule: 'strict-input',
			message: 'a schema for what a request brings ends in .strict(): unknown fields are refused'
		});
	}
	return out;
}

// error-message: `errMessage` (src/lib/shared/error-message.ts) gives the words of an error; the same
// expression stood written out in ninety places (audit 2026-12-23).
export function checkErrorMessage(path, text) {
	if (norm(path) === 'src/lib/shared/error-message.ts') return [];
	return [
		...text.matchAll(/\b(\w+)\s+instanceof\s+Error\s*\?\s*\1\.message\s*:\s*String\(\1\)/g)
	].map((m) => ({
		path,
		line: text.slice(0, m.index).split('\n').length,
		rule: 'error-message',
		message: 'use errMessage() from src/lib/shared/error-message.ts'
	}));
}

// signed-in: who sent a request comes from signedIn(), which answers 401 when nobody did;
// db-cast: a function called inside a transaction takes DbOrTx. A transaction called a Db has no
// `$client`, and the cast hid that from the compiler (audit 2026-12-23).
const HABITS = [
	['signed-in', /\blocals\.user!/g, 'use signedIn(event) from src/lib/server/auth/signed-in.ts'],
	['db-cast', /\bas unknown as Db\b/g, 'let the called function take DbOrTx (src/lib/server/db)']
];
export function checkHabits(path, text) {
	if (!/^src\/.*\.ts$/.test(norm(path)) || TEST_FILE.test(path)) return [];
	return HABITS.flatMap(([rule, re, message]) =>
		[...text.matchAll(re)].map((m) => ({
			path,
			line: text.slice(0, m.index).split('\n').length,
			rule,
			message
		}))
	);
}

const withoutComments = (text) =>
	text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const ROUTE_FILE = /(^|\/)(\+[\w.-]+|hooks[\w.]*|index)\.(ts|js|svelte)$/;
const TEST_FILE = /\.(spec|test|perf)\.ts$/;

/**
 * unused: an export, a component or a message key that nothing names, tests included. `files` maps
 * each file of the project to its text; a name counts as used wherever it stands, so what is
 * reported is dead for certain. Allowed with `dup-check: allow unused` above it.
 */
export function checkUnused(files, messages = '') {
	const holders = new Map();
	for (const [path, text] of files)
		for (const w of new Set(text.match(/[A-Za-z_$][\w$]*/g)))
			holders.set(w, [...(holders.get(w) ?? []), path]);
	const out = [];
	const report = (path, line, what) =>
		out.push({ path, line, rule: 'unused', message: `${what} is used nowhere; remove it` });
	for (const [path, text] of files) {
		if (!/^(src|agent\/src)\//.test(path) || isExempt(path) || TEST_FILE.test(path)) continue;
		if (ROUTE_FILE.test(path)) continue;
		if (path.endsWith('.svelte')) {
			const name = path.split('/').at(-1);
			if (![...files].some(([p, t]) => p !== path && t.includes(name))) report(path, 1, name);
			continue;
		}
		const lines = text.split('\n');
		const code = withoutComments(text);
		lines.forEach((line, i) => {
			const name =
				/^export (?:async )?(?:function\*?|const|let|class) ([\w$]+)/.exec(line)?.[1] ?? null;
			if (name === null || holders.get(name).some((p) => p !== path)) return;
			if (code.split(/[^\w$]+/).filter((w) => w === name).length > 1) return;
			if (!allowed(lines, i, 'unused')) report(path, i + 1, name);
		});
	}
	messages.split('\n').forEach((line, i) => {
		const key = /^\t"([^"$]+)":/.exec(line)?.[1];
		if (key && !holders.has(key)) report('messages/tr.json', i + 1, `message ${key}`);
	});
	return out;
}

/** undeclared-package: what the source imports stands in package.json, not only in a dependency's. */
export function checkPackages(files, packageJson) {
	const pkg = JSON.parse(packageJson);
	const known = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
	const out = [];
	for (const [path, text] of files) {
		if (!/^(src|agent\/src|server)\//.test(path) || path.includes('/paraglide/')) continue;
		const lines = text.split('\n');
		for (const m of text.matchAll(/(?:^import [^'"]*|\bfrom |\bimport\()['"]([^'"]+)['"]/gm)) {
			if (/^[.#$/]|^node:|[:${]/.test(m[1])) continue;
			const name = m[1]
				.split('/')
				.slice(0, m[1].startsWith('@') ? 2 : 1)
				.join('/');
			if (known.has(name)) continue;
			const line = text.slice(0, m.index).split('\n').length;
			if (isComment(lines[line - 1].trim())) continue;
			out.push({
				path,
				line,
				rule: 'undeclared-package',
				message: `${name} is imported but not declared in package.json`
			});
		}
	}
	return out;
}

/** What a file of the panel or the agent loads of the others (types are gone when it runs). */
function loadsOf(path, text, files) {
	const out = [];
	const code = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
	for (const x of code.matchAll(
		/^(?:import|export)\s+(?!type\b)([^'";=()]*?)\bfrom\s*'([^']+)'/gm
	)) {
		const named = /^\s*\{([^}]*)\}\s*$/.exec(x[1]);
		const names = named?.[1]
			.split(',')
			.map((n) => n.trim())
			.filter(Boolean);
		if (names?.length && names.every((n) => n.startsWith('type '))) continue;
		const from = x[2];
		const target = from.startsWith('#lib/')
			? `src/lib/${from.slice(5)}`
			: from.startsWith('.')
				? norm(join(dirname(path), from))
				: null;
		const file = target && [target, target.replace(/\.js$/, '.ts')].find((t) => files.has(t));
		if (file) out.push({ file, line: code.slice(0, x.index).split('\n').length });
	}
	return out;
}

/**
 * import-cycle: modules that load each other, over however many others, cannot be tested, moved or
 * read alone, and a constant one of them makes of another while it loads is undefined (audit
 * 2026-12-26: two knots of 13 and 16 modules). What both need goes to a file of its own; who has to
 * hear of a change is told through a hook. Named once for each knot.
 *
 * agent-imports: the agent takes from the panel only what is in `src/lib/shared`.
 *
 * server-imports: `src/lib/*.ts` is read by the server and by the pages, so what the server loads of
 * it, over however many files, holds no state of a page (`*.svelte.ts`) and no component: such state
 * is one for all requests there (quality review 2026-12-26). What a page asks of the panel goes to a
 * file only pages load. `datetime-prefs` is the server's setting, filled there on purpose.
 */
export function checkLoads(files) {
	const out = [];
	const own = [...files.keys()].filter(
		(p) =>
			/^(src\/(lib|routes)|agent\/src)\/.*\.ts$/.test(p) && !/\.(spec|test|perf|d)\.ts$/.test(p)
	);
	const loads = new Map(own.map((p) => [p, loadsOf(p, files.get(p), files)]));
	for (const [path, list] of loads)
		if (path.startsWith('agent/'))
			for (const l of list)
				if (l.file.startsWith('src/') && !l.file.startsWith('src/lib/shared/'))
					out.push({
						path,
						line: l.line,
						rule: 'agent-imports',
						message: `the agent loads ${l.file}: only src/lib/shared is for both`
					});
	const ofPages = (p) => /\.svelte(\.ts)?$/.test(p) && p !== 'src/lib/datetime-prefs.svelte.ts';
	for (const path of own) {
		if (!/^src\/lib\/server\/|\/\+(page|layout)\.server\.ts$|\/\+server\.ts$/.test(path)) continue;
		const seen = new Set();
		const reach = (p, first, way) => {
			for (const l of loads.get(p) ?? []) {
				const line = first ?? l.line;
				// what another server file loads is said there
				if (l.file.startsWith('src/lib/server/') || seen.has(l.file)) continue;
				seen.add(l.file);
				if (ofPages(l.file))
					out.push({
						path,
						line,
						rule: 'server-imports',
						message: `the server loads state of a page: ${[...way, l.file].join(' > ')}`
					});
				else reach(l.file, line, [...way, l.file]);
			}
		};
		reach(path, null, []);
	}
	const state = new Map();
	const way = [];
	const visit = (p) => {
		state.set(p, 'open');
		way.push(p);
		for (const l of loads.get(p) ?? []) {
			const at = state.get(l.file);
			if (at === 'open')
				out.push({
					path: p,
					line: l.line,
					rule: 'import-cycle',
					message: [...way.slice(way.indexOf(l.file)), l.file].join(' > ')
				});
			else if (!at && loads.has(l.file)) visit(l.file);
		}
		way.pop();
		state.set(p, 'done');
	};
	for (const p of own) if (!state.has(p)) visit(p);
	return out;
}

/** The checks that need the whole project at once. */
function checkProject(rootDir) {
	const manifest = join(rootDir, 'package.json');
	// a tree without one (the self-test fixtures) is no project
	if (!existsSync(manifest)) return [];
	const files = new Map();
	for (const dir of [
		'src',
		'agent',
		'server',
		'e2e',
		'e2e-real',
		'e2e-live',
		'scripts',
		'install'
	]) {
		const found = [];
		walkAll(join(rootDir, dir), found);
		for (const abs of found) files.set(norm(relative(rootDir, abs)), readFileSync(abs, 'utf8'));
	}
	const messages = join(rootDir, 'messages/tr.json');
	return [
		...checkUnused(files, existsSync(messages) ? readFileSync(messages, 'utf8') : ''),
		...checkPackages(files, readFileSync(manifest, 'utf8')),
		...checkLoads(files),
		...checkTestTwins(files),
		...[...files].flatMap(([rel, text]) => checkWholeAgent(rel, text)),
		...checkFakeBranches(files),
		...checkLongFiles(new Map([...files, ...shellFiles(rootDir)]))
	];
}
function shellFiles(rootDir) {
	const inside = existsSync(join(rootDir, 'install')) ? readdirSync(join(rootDir, 'install')) : [];
	return ['install.sh', ...inside.filter((n) => n.endsWith('.sh')).map((n) => `install/${n}`)]
		.filter((rel) => existsSync(join(rootDir, rel)))
		.map((rel) => [rel, readFileSync(join(rootDir, rel), 'utf8')]);
}
function walkAll(dir, out) {
	if (!existsSync(dir)) return;
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name === 'node_modules' || e.name === 'paraglide' || e.name.startsWith('.')) continue;
		if (e.isDirectory()) walkAll(join(dir, e.name), out);
		else if (/\.(ts|js|mjs|svelte|html)$/.test(e.name)) out.push(join(dir, e.name));
	}
}

export function run(rootDir) {
	const files = [];
	walk(rootDir, join(rootDir, 'src'), files);
	const out = [];
	for (const lang of ['tr', 'en']) {
		const rel = `messages/${lang}.json`;
		// a tree without messages (the self-test fixtures) has no keys to check
		if (existsSync(join(rootDir, rel)))
			out.push(...checkMessageKeys(rel, readFileSync(join(rootDir, rel), 'utf8')));
	}
	const glossary = join(rootDir, 'docs/GLOSSARY.md');
	const turkish = join(rootDir, 'messages/tr.json');
	if (existsSync(glossary) && existsSync(turkish))
		out.push(...checkGlossary(readFileSync(glossary, 'utf8'), readFileSync(turkish, 'utf8')));
	if (existsSync(glossary)) {
		const terms = readFileSync(glossary, 'utf8');
		const docs = readdirSync(join(rootDir, 'docs')).filter(
			(name) => name.endsWith('.md') && name !== 'GLOSSARY.md'
		);
		for (const rel of ['README.md', ...docs.sort().map((name) => `docs/${name}`)])
			if (existsSync(join(rootDir, rel)))
				out.push(...checkGlossaryDoc(terms, rel, readFileSync(join(rootDir, rel), 'utf8')));
	}
	const agentFiles = [];
	walk(rootDir, join(rootDir, 'agent/src'), agentFiles);
	for (const abs of agentFiles.sort()) {
		const rel = norm(relative(rootDir, abs));
		const text = readFileSync(abs, 'utf8');
		out.push(...checkOsWords(rel, text));
		out.push(...checkDurableWrites(rel, text));
		out.push(...checkErrorMessage(rel, text));
	}
	for (const abs of files.sort()) {
		const rel = norm(relative(rootDir, abs));
		const text = readFileSync(abs, 'utf8');
		out.push(...checkSource(rel, text));
		out.push(...checkNoticeText(rel, text));
		out.push(...checkCookies(rel, text));
		out.push(...checkOwnLookups(rel, text));
		out.push(...checkEarlyLoads(rel, text));
		out.push(...checkRecordKey(rel, text));
		out.push(...checkLostDocs(rel, text));
		out.push(...checkDangerDirect(rel, text));
		out.push(...checkUnnamedField(rel, text));
		out.push(...checkRemoveCheckbox(rel, text));
		out.push(...checkPaletteTone(rel, text));
		out.push(...checkSolidDanger(rel, text));
		out.push(...checkTabCards(rel, text));
		out.push(...checkSearchAddress(rel, text));
		out.push(...checkOpTable(rel, text));
		out.push(...checkBarePolls(rel, text));
		out.push(...checkLooseSchemas(rel, text));
		out.push(...checkErrorMessage(rel, text));
		out.push(...checkHabits(rel, text));
	}
	out.push(...checkProject(rootDir));
	return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const findings = run(process.argv[2] ?? process.cwd());
	for (const f of findings) console.log(`${f.path}:${f.line}: ${f.rule}: ${f.message}`);
	process.exitCode = findings.length ? 1 : 0;
}
