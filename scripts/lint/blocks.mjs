// The rules of one form, card or page header of a component: what stands together in it.
import { allowed, blockRanges, isComment, tagAt } from './text.mjs';

const FORM_CONTROL =
	/<(Input|NumberInput|SecretInput|TextField|NumberField|SelectField|Textarea|Select|Checkbox|CheckboxGroup|Switch|Toggle|SegmentedControl|CopyField|input|select|textarea)(?=[\s/>])/g;

// multi-primary: more than one primary button inside one <form> or <PageHeader>. A Button or a
// LoadingButton without `variant` is the primary one too: the check counted only a variant that
// was written out, so two plain buttons in one form passed.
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

/** Every rule of a block, for the lines of one component. */
export function checkBlocks(path, lines, add) {
	checkFieldRows(lines, add);
	checkPrimaryBlocks(lines, /<form(?=[\s>])/, /<\/form\s*>/, 'form', add);
	checkPrimaryBlocks(lines, /<PageHeader(?=[\s>/])/, /<\/PageHeader\s*>/, 'PageHeader', add);
	checkLonelyForms(lines, add);
	checkCardRefresh(lines, add);
	checkHeaderActions(lines, /\{#snippet \w*[tT]ools\(\)\}/, /\{\/snippet\}/, 'tools', add);
	checkSharedParts(path, lines, add);
}
