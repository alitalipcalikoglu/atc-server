import { tempDir } from './lib/temp-dir.mjs';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import {
	checkCookies,
	checkLooseSchemas,
	checkNoticeText,
	checkOsWords,
	checkBarePolls,
	checkDurableWrites,
	checkEnvelopes,
	checkUnitState,
	checkEarlyLoads,
	checkOpTable,
	checkLostDocs,
	checkErrorMessage,
	checkHabits,
	checkHandSleep,
	checkOwnLookups,
	checkReportTags
} from './lint/code.mjs';
import {
	checkMenuDots,
	checkMessageKeys,
	checkGlossary,
	checkGlossaryDoc,
	foreignTerms
} from './lint/words.mjs';
import {
	checkTestTwins,
	checkWholeAgent,
	checkFakeBranches,
	checkFakeImports,
	checkFolderPairs,
	checkGuardTable,
	checkLongFiles,
	checkPm2Turns,
	checkLoads,
	checkPackages,
	checkUnused
} from './lint/project.mjs';
import {
	checkRecordKey,
	checkDangerDirect,
	checkUnnamedField,
	checkNewPassword,
	checkRemoveCheckbox,
	checkPaletteTone,
	checkSolidDanger,
	checkIconTwice,
	checkTabCards,
	TAB_CARDS_MAX,
	checkSearchAddress
} from './lint/component.mjs';
import { checkSource } from './lint/lines.mjs';
import { run } from './dup-check.mjs';

// Shared 4-line header; every violating fixture puts its violation on line 5.
const HEADER = [
	'<script lang="ts">',
	"  import { Button } from '$lib/components/ui/button';",
	'</script>',
	''
];

// One violation per rule, each file otherwise clean. `at` is the expected 1-based line.
const CASES = [
	{
		rule: 'label-dash',
		file: 'src/routes/dash/+page.svelte',
		body: ["<script module>import MinusIcon from '@lucide/svelte/icons/minus';</script>"],
		at: 5
	},
	{
		rule: 'raw-table',
		file: 'src/routes/table/+page.svelte',
		body: ["<script module>import * as Table from '#lib/components/ui/table/index.js';</script>"],
		at: 5
	},
	{
		rule: 'raw-row-menu',
		file: 'src/routes/menu/+page.svelte',
		body: [
			"<script module>import * as M from '#lib/components/ui/dropdown-menu/index.js';</script>"
		],
		at: 5
	},
	{
		rule: 'raw-element',
		file: 'src/routes/raw/+page.svelte',
		body: ['<select class="w-full"></select>'],
		at: 5
	},
	{
		rule: 'confirm-native',
		file: 'src/routes/confirm/+page.svelte',
		body: ["<Button onclick={() => confirm('Are you sure?')}>{m.delete_item()}</Button>"],
		at: 5
	},
	{
		rule: 'tiny-text',
		file: 'src/routes/tiny/+page.svelte',
		body: ['<p class="text-[11px]">{m.a()}</p>'],
		at: 5
	},
	{
		rule: 'small-control',
		file: 'src/routes/small/+page.svelte',
		body: ['<Button class="h-7" size="sm">{m.save()}</Button>'],
		at: 5
	},
	{
		rule: 'multi-primary',
		file: 'src/routes/form/+page.svelte',
		body: [
			'<form method="POST">',
			'  <Button variant="primary">{m.save()}</Button>',
			'  <Button variant="primary">{m.save_again()}</Button>',
			'</form>'
		],
		at: 7
	},
	{
		rule: 'hint-misuse',
		file: 'src/routes/hint/+page.svelte',
		body: ['<div><Hint>{m.h()}</Hint><Button>{m.b()}</Button></div>'],
		at: 5
	},
	{
		rule: 'label-wrapper',
		file: 'src/routes/label/+page.svelte',
		body: ['<label class="block">{m.name()}</label>'],
		at: 5
	},
	{ rule: 'ui-literal', file: 'src/routes/literal/+page.svelte', body: ['<p>Kaydet</p>'], at: 5 },
	{
		rule: 'ui-literal',
		file: 'src/routes/placeholder/+page.svelte',
		body: ['<Label for="n">{m.n()}</Label><Input id="n" placeholder="Adınız" />'],
		at: 5
	},
	{
		rule: 'dark-variant',
		file: 'src/routes/dark/+page.svelte',
		body: ['<div class="dark:bg-black">{m.a()}</div>'],
		at: 5
	},
	{
		rule: 'text-white',
		file: 'src/routes/white/+page.svelte',
		body: ['<span class="text-white">{m.a()}</span>'],
		at: 5
	},
	{
		rule: 'page-tabs',
		file: 'src/routes/tabs/+page.svelte',
		body: [
			'<Card.Root>{m.a()}</Card.Root>',
			'<Card.Root>{m.b()}</Card.Root>',
			'<Card.Root>{m.c()}</Card.Root>'
		],
		at: 3,
		header: false
	}
];

// Fixtures that must produce no findings.
const CLEAN = {
	'src/routes/clean/+page.svelte': [
		...HEADER,
		'<Button>{m.some_key()}</Button>',
		'<Label for="x">{m.some_key()}</Label>',
		'<Input id="x" bind:value={x} />',
		'<p>{m.some_key()} {count}</p>'
	],
	// shadcn-svelte components are exempt from every rule.
	'src/lib/components/ui/thing/thing.svelte': [
		...HEADER,
		'<button class="x">{m.save()}</button>',
		'<input />',
		'<table></table>',
		"<p onclick={() => confirm('x')}>{m.go()}</p>"
	],
	'src/lib/paraglide/messages.js': ["export const f = () => confirm('x');"],
	// allow comments, same line and previous line
	'src/routes/allow/+page.svelte': [
		...HEADER,
		'<!-- dup-check: allow raw-element -->',
		'<button class="x">{m.a()}</button>',
		'<select class="w-full"></select> <!-- dup-check: allow raw-element -->',
		'<input type="hidden" name="a" value="1" />',
		'<!-- dup-check: allow label-wrapper -->',
		'<label class="block">{m.name()}</label>'
	],
	// comments and identifiers that merely contain confirm/alert are not calls
	'src/lib/clean.ts': [
		'// confirm(x) in a comment',
		'export const ok = confirmDialog();',
		'const el = window.alertBox;',
		'export const c = ConfirmButton;'
	],
	// Tabs.Content groups the cards, so the page has only two outside it
	'src/routes/tabs-ok/+page.svelte': [
		...HEADER,
		'<Card>{m.a()}</Card>',
		'<Card>{m.b()}</Card>',
		'<Tabs.Content value="x">',
		'  <Card>{m.c()}</Card>',
		'  <Card>{m.d()}</Card>',
		'</Tabs.Content>'
	]
};

// Test case for the wrong allow rule: a raw-element allow does not silence label-wrapper.
const WRONG_ALLOW = {
	'src/routes/wrong-allow/+page.svelte': [
		...HEADER,
		'<!-- dup-check: allow raw-element -->',
		'<label class="block">{m.name()}</label>'
	]
};

// Fixtures for the second batch of rules. `expect` lists [rule, line] pairs, in order.
const NEW_CASES = [
	{
		file: 'src/routes/records/+page.svelte',
		lines: [...HEADER, '<ul class="divide-y rounded-md"></ul>'],
		expect: [['record-table', 5]]
	},
	{
		file: 'src/routes/consts/+page.svelte',
		lines: [
			'<script lang="ts">',
			"  const cardClass = 'px-4 py-2 rounded';",
			'</script>',
			'<p>{m.a()}</p>'
		],
		expect: [['class-const', 2]]
	},
	{
		file: 'src/routes/checkbox/+page.svelte',
		lines: [...HEADER, '<label class="flex"><Checkbox bind:checked={notify} /></label>'],
		expect: [
			['label-wrapper', 5],
			['checkbox-label', 5]
		]
	},
	{
		file: 'src/routes/lonely/+page.svelte',
		lines: [
			...HEADER,
			'<form method="POST">',
			'  <Checkbox name="notify" bind:checked={notify} />',
			'  <Button type="submit">{m.save()}</Button>',
			'</form>'
		],
		expect: [['lonely-form', 5]]
	}
];

const TS_CONFIRM = {
	file: 'src/lib/ask.ts',
	body: [
		'export function ask(): boolean {',
		"  if (confirm('Are you sure?')) {",
		'    return true;',
		'  }',
		'  return false;',
		'}'
	],
	at: 2
};

let root;

function write(rel, lines) {
	const abs = join(root, rel);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, lines.join('\n') + '\n');
}

before(() => {
	root = tempDir('dup-check-');
	for (const c of CASES) {
		const lines = c.header === false ? c.body : [...HEADER, ...c.body];
		write(c.file, lines);
	}
	for (const [rel, lines] of Object.entries({ ...CLEAN, ...WRONG_ALLOW })) write(rel, lines);
	write(TS_CONFIRM.file, TS_CONFIRM.body);
	for (const c of NEW_CASES) write(c.file, c.lines);
});

after(() => {
	rmSync(root, { recursive: true, force: true });
});

describe('run() over a mini src tree', () => {
	const findings = () => run(root);

	test('each violating fixture fires its rule exactly once, on the right line, and nothing else', () => {
		for (const c of CASES) {
			const mine = findings().filter((f) => f.path === c.file);
			assert.equal(mine.length, 1, `${c.file}: expected 1 finding, got ${JSON.stringify(mine)}`);
			assert.equal(mine[0].rule, c.rule, `${c.file}: wrong rule`);
			assert.equal(mine[0].line, c.at, `${c.file}: wrong line`);
		}
	});

	test('second batch of rules fires on the expected lines and nothing else', () => {
		for (const c of NEW_CASES) {
			const mine = findings()
				.filter((f) => f.path === c.file)
				.map((f) => [f.rule, f.line]);
			assert.deepEqual(mine, c.expect, c.file);
		}
	});

	test('ts file fires confirm-native on the right line', () => {
		const mine = findings().filter((f) => f.path === TS_CONFIRM.file);
		assert.deepEqual(
			mine.map((f) => [f.rule, f.line]),
			[['confirm-native', TS_CONFIRM.at]]
		);
	});

	test('clean files produce zero findings', () => {
		for (const rel of Object.keys(CLEAN)) {
			assert.deepEqual(
				findings().filter((f) => f.path === rel),
				[],
				rel
			);
		}
	});

	test('a raw-element allow does not silence label-wrapper', () => {
		const mine = findings().filter((f) => f.path === 'src/routes/wrong-allow/+page.svelte');
		assert.deepEqual(
			mine.map((f) => [f.rule, f.line]),
			[['label-wrapper', 6]]
		);
	});

	test('paths are relative to the root and findings are sorted by file', () => {
		const all = findings();
		assert.ok(all.every((f) => !f.path.startsWith('/')));
		assert.ok(all.length > 0);
	});

	test('a missing src directory yields no findings', () => {
		assert.deepEqual(run(join(root, 'does-not-exist')), []);
	});
});

describe('checkSource() unit cases', () => {
	test('header actions must be the icon components in the standard order', () => {
		const rules = (src) => checkSource('src/a.svelte', src).map((f) => f.rule);
		assert.deepEqual(
			rules(
				'{#snippet tools()}\n<SearchField id="q" label={m.q()} />\n<RefreshButton scope="apps" />\n<AddButton label={m.a()} />\n<HeaderIconButton label={m.b()} icon={X} />\n{/snippet}'
			),
			[]
		);
		assert.deepEqual(
			rules(
				'{#snippet tools()}\n<AddButton label={m.a()} />\n<RefreshButton scope="apps" />\n{/snippet}'
			),
			['header-actions']
		);
		assert.deepEqual(
			rules('{#snippet tools()}\n<Button class="tap">{m.x()}</Button>\n{/snippet}'),
			['header-actions']
		);
		assert.deepEqual(
			rules(
				'{#snippet tools()}\n<ConfirmForm action="?/x" label={m.y()} title={m.t()} description={m.d()} confirmLabel={m.c()} />\n{/snippet}'
			),
			['header-actions']
		);
		assert.deepEqual(
			rules(
				'{#snippet tools()}\n<ConfirmForm action="?/x" iconComponent={EraserIcon} label={m.y()} title={m.t()} description={m.d()} confirmLabel={m.c()} />\n{/snippet}'
			),
			[]
		);
	});

	test('cards, tabs and links have one shared implementation', () => {
		const at = (src, file = 'src/routes/x/+page.svelte') =>
			checkSource(file, src).map((f) => f.rule);
		assert.deepEqual(at('<Card.Header>'), ['raw-card']);
		assert.deepEqual(at('<Card.Header>', 'src/lib/components/app/SectionCard.svelte'), []);
		assert.deepEqual(at('<Tabs.Root value={x}>'), ['raw-tabs']);
		assert.deepEqual(at('<a href="/apps">{m.x()}</a>'), ['app-link']);
		assert.deepEqual(at("<a href={href('/apps')}>{m.x()}</a>"), []);
		assert.deepEqual(at('<a\n\thref="/apps"\n>{m.x()}</a>'), ['app-link']);
		assert.deepEqual(at("<a href={resolve('/apps')}>{m.x()}</a>"), ['app-link']);
		assert.deepEqual(at('<form use:enhance={() => {'), ['raw-submit']);
		assert.deepEqual(at('<form use:enhance={forms.time.enhance}>'), []);
		assert.deepEqual(at('<Switch checked={x} aria-label={m.x()} />'), ['raw-switch']);
		assert.deepEqual(at('<SwitchRow label={m.x()} bind:checked={x} />'), []);
		assert.deepEqual(at("<script>\nconst r = await postAction(act('x'), {});\n</script>"), [
			'raw-action'
		]);
		assert.deepEqual(at('<EmptyState title={m.filter_empty_title()} />'), ['raw-filter']);
		assert.deepEqual(at('<Alert.Root role="status">'), ['raw-alert']);
		assert.deepEqual(at('<p id="x" class="text-sm text-muted-foreground">{m.x()}</p>'), [
			'raw-muted'
		]);
		assert.deepEqual(at('<form action={actionUrl(page.url.search, name)}></form>'), [
			'raw-action-url'
		]);
		assert.deepEqual(at('<FormDialog\n\topen={picked !== null}\n/>'), ['one-way-open']);
		assert.deepEqual(at('<FormDialog bind:open={asking} />'), []);
		assert.deepEqual(at('<FormDialog\n\tbind:open={\n\t\t() => a !== null,'), []);
		// files and API addresses have no language
		assert.deepEqual(at('<link rel="manifest" href="/manifest.webmanifest" />'), []);
		assert.deepEqual(at("<a href={resolve('/api/x')}>{m.x()}</a>"), []);
		// a tag whose attributes start on the next line counts as well
		const cards = '<SectionCard title={m.a()} />\n'.repeat(3);
		assert.deepEqual(at(`<PageTabs\n\tvalue={x}\n>\n${cards}</PageTabs>`), []);
		assert.deepEqual(at('<Tabs.Root\n\tvalue={x}>'), ['raw-tabs']);
	});

	test('hidden input is allowed, visible input is not', () => {
		assert.deepEqual(checkSource('src/a.svelte', '<input type="hidden" name="x" />'), []);
		const r = checkSource('src/a.svelte', '<input name="x" />');
		assert.deepEqual(
			r.map((f) => f.rule),
			['raw-element']
		);
	});

	test('exempt paths return nothing', () => {
		assert.deepEqual(
			checkSource(
				'src/lib/components/ui/button/button.svelte',
				'<button class="text-white">{m.go()}</button>'
			),
			[]
		);
		assert.deepEqual(checkSource('src/lib/paraglide/messages.js', "confirm('x')"), []);
	});

	test('non-src/non-scanned extensions are ignored', () => {
		assert.deepEqual(checkSource('src/a.css', 'text-white'), []);
	});

	test('h-6 without a button is not flagged; with a Button it is', () => {
		assert.deepEqual(checkSource('src/a.svelte', '<div class="h-6">{m.a()}</div>'), []);
		assert.deepEqual(
			checkSource('src/a.svelte', '<Button class="h-6">{m.a()}</Button>').map((f) => f.rule),
			['small-control']
		);
	});

	test('more than 3 Hint elements in a file fires once, on the fourth', () => {
		const lines = [
			'<Hint>{m.a()}</Hint>',
			'<Hint>{m.b()}</Hint>',
			'<Hint>{m.c()}</Hint>',
			'<Hint>{m.d()}</Hint>'
		];
		assert.deepEqual(
			checkSource('src/a.svelte', lines.join('\n')).map((f) => [f.rule, f.line]),
			[['hint-misuse', 4]]
		);
	});

	test('a PageHeader with two primary buttons fires on the second', () => {
		const lines = [
			'<PageHeader title={m.t()}>',
			'  <Button variant="default">{m.a()}</Button>',
			'  <Button variant="primary">{m.b()}</Button>',
			'</PageHeader>'
		];
		assert.deepEqual(
			checkSource('src/a.svelte', lines.join('\n')).map((f) => [f.rule, f.line]),
			[['multi-primary', 3]]
		);
	});

	// regression: two buttons without a variant in one form passed the check
	test('multi-primary: a button without a variant is the primary one too', () => {
		const rules = (body) =>
			checkSource('src/routes/a/+page.svelte', body.join('\n')).map((f) => f.rule);
		assert.deepEqual(
			rules([
				'<form method="POST">',
				'  <LoadingButton type="submit">{m.save()}</LoadingButton>',
				'  <Button>{m.apply()}</Button>',
				'</form>'
			]).filter((r) => r === 'multi-primary'),
			['multi-primary']
		);
		assert.deepEqual(
			rules([
				'<form method="POST">',
				'  <Button variant="secondary">{m.cancel()}</Button>',
				'  <LoadingButton type="submit">{m.save()}</LoadingButton>',
				'</form>'
			]).filter((r) => r === 'multi-primary'),
			[]
		);
	});

	// regression: a browser subscription was removed by the click, without a question
	test('danger-direct: a DangerIconButton only opens the confirm', () => {
		const rules = (body) =>
			checkDangerDirect('src/routes/a/ListTab.svelte', body.join('\n')).map((f) => f.rule);
		assert.deepEqual(
			rules([
				'<DangerIconButton',
				'  label={m.x()}',
				'  onclick={() => void removeRow(s.id)}',
				'/>'
			]),
			['danger-direct']
		);
		assert.deepEqual(rules(['<DangerIconButton label={m.x()} onclick={remove} />']), [
			'danger-direct'
		]);
		assert.deepEqual(
			rules([
				'<!-- the page asks; dup-check: allow danger-direct -->',
				'<DangerIconButton label={m.x()} onclick={() => onremove(k)} />'
			]),
			[]
		);
		assert.deepEqual(
			rules([
				'<DangerIconButton',
				'  label={m.x()}',
				'  onclick={() =>',
				"    (active = { kind: 'remove', row })}",
				'/>',
				'<DangerIconButton label={m.x()} onclick={() => (removing = r)} />'
			]),
			[]
		);
	});

	// regression: rules marked as linted that no check looked at
	test('unnamed-field: a text field has a label one can read', () => {
		const rules = (body) =>
			checkUnnamedField('src/routes/a/Form.svelte', body.join('\n')).map((f) => f.rule);
		assert.deepEqual(rules(['<Input aria-label={m.x()} bind:value />']), ['unnamed-field']);
		assert.deepEqual(rules(['<Textarea placeholder={m.x()} bind:value />']), ['unnamed-field']);
		assert.deepEqual(
			rules(['<Label for="a">{m.x()}</Label>', '<Input id="a" name="a" bind:value />']),
			[]
		);
		assert.deepEqual(
			checkUnnamedField('src/lib/components/ui/input/input.svelte', '<Input />'),
			[]
		);
	});

	// user request (2026-12-28): a form asked once for a password it made, and showed no way to read it
	test('keeps a new password in the one component that asks for it twice', () => {
		const rules = (/** @type {string} */ body, at = 'src/routes/a/Form.svelte') =>
			checkNewPassword(at, body).map((f) => f.rule);
		assert.deepEqual(rules('<TextField type="password" autocomplete="new-password" />'), [
			'new-password'
		]);
		assert.deepEqual(rules('<Input id="a" type="password" />'), ['new-password']);
		assert.deepEqual(rules('<TextField type="password" autocomplete="current-password" />'), []);
		assert.deepEqual(
			rules('autocomplete="new-password"', 'src/lib/components/app/NewPasswordFields.svelte'),
			[]
		);
	});

	// regression: the rule was marked as checked and nothing checked it
	test('remove-checkbox: removing is a button of its own, not a checkbox beside Save', () => {
		const rules = (body) =>
			checkRemoveCheckbox('src/routes/a/Form.svelte', body.join('\n')).map((f) => f.rule);
		assert.deepEqual(
			rules([
				'<form method="POST" action="?/save">',
				'  <Input id="a" name="title" />',
				'  <Checkbox id="b" name="removeLogo" value="1" />',
				'  <Button type="submit">{m.save()}</Button>',
				'</form>'
			]),
			['remove-checkbox']
		);
		assert.deepEqual(
			rules([
				'<FormDialog action={act("save")}>',
				'  <Switch name="reset_counters" />',
				'</FormDialog>'
			]),
			['remove-checkbox']
		);
		// a choice of a removal that is itself asked about
		assert.deepEqual(
			rules([
				'<FormDialog',
				'  danger',
				'  action={act("deleteUser")}',
				'>',
				'  <Checkbox id="h" name="removeHome" value="1" />',
				'</FormDialog>'
			]),
			[]
		);
		// the window before was about a removal, this one is not
		assert.deepEqual(
			rules([
				'<FormDialog danger action={act("delete")}></FormDialog>',
				'<FormDialog action={act("save")}>',
				'  <Checkbox name="deleteOld" />',
				'</FormDialog>'
			]),
			['remove-checkbox']
		);
		assert.deepEqual(rules(['<Checkbox name="remember" />', '<input name="removeAll" />']), []);
		assert.deepEqual(
			checkRemoveCheckbox('src/lib/components/ui/x/x.svelte', '<Checkbox name="removeAll" />'),
			[]
		);
	});

	// found by the sweep of the windows (2026-12-25): the confirm button was white on light red
	test('solid-danger: a solid red surface has its own colour', () => {
		const rules = (line) => checkSolidDanger('src/routes/a/Ask.svelte', line).map((f) => f.rule);
		assert.deepEqual(rules('<Button class="bg-destructive text-on-accent">{m.x()}</Button>'), [
			'solid-danger'
		]);
		assert.deepEqual(rules('<Button class="bg-danger-solid text-on-accent">{m.x()}</Button>'), []);
		assert.deepEqual(rules('<span class="bg-destructive/15 text-destructive">{m.x()}</span>'), []);
	});

	test('palette-tone: colours are theme tokens', () => {
		const rules = (line) => checkPaletteTone('src/routes/a/Card.svelte', line).map((f) => f.rule);
		assert.deepEqual(rules('<p class="text-red-500">{m.x()}</p>'), ['palette-tone']);
		assert.deepEqual(rules('<div class="bg-slate-100 p-2"></div>'), ['palette-tone']);
		assert.deepEqual(rules('<p class="text-destructive bg-muted/50 gap-2 p-10">{m.x()}</p>'), []);
	});

	// regression: a tab of seven unrelated cards passed, the check looked at pages only
	// regression: the two arrows meant "read again" and "ask the package servers" in one card
	test('icon-twice: two different actions do not share an icon', () => {
		const icon = (name, file) => `	import ${name} from '@lucide/svelte/icons/${file}';`;
		const button = (name, words) => `<HeaderIconButton label={m.${words}()} icon={${name}} />`;
		const rules = (...lines) =>
			checkIconTwice('src/routes/x/A.svelte', lines.join('\n')).map((f) => f.rule);
		const play = icon('PlayIcon', 'play');
		assert.deepEqual(rules(play, button('PlayIcon', 'run'), button('PlayIcon', 'resume')), [
			'icon-twice'
		]);
		assert.deepEqual(rules(play, button('PlayIcon', 'run'), button('PlayIcon', 'run')), []);
		assert.deepEqual(
			rules(
				...[play, button('PlayIcon', 'run'), '<!-- dup-check: allow icon-twice (the same) -->'],
				button('PlayIcon', 'resume')
			),
			[]
		);
		assert.deepEqual(rules(icon('AgainIcon', 'refresh-cw')), ['icon-twice']);
	});
	test('tab-cards: a tab with too many cards is split into views', () => {
		const cards = (n) => Array.from({ length: n }, () => '<SectionCard title={m.x()} />');
		const rules = (path, body) => checkTabCards(path, body.join('\n')).map((f) => f.rule);
		const tab = 'src/routes/(app)/server/SettingsTab.svelte';
		assert.deepEqual(rules(tab, cards(TAB_CARDS_MAX + 1)), ['tab-cards']);
		assert.deepEqual(rules(tab, cards(TAB_CARDS_MAX)), []);
		assert.deepEqual(rules(tab, ['<PageTabs tabs={VIEWS}>', ...cards(9), '</PageTabs>']), []);
		assert.deepEqual(rules('src/routes/(app)/server/+page.svelte', cards(9)), []);
	});

	// regression: most list searches were not kept in the address
	test('search-address: a list starts from the query in the address', () => {
		const rules = (body) =>
			checkSearchAddress('src/routes/a/ListTab.svelte', body.join('\n')).map((f) => f.rule);
		assert.deepEqual(
			rules(["let query = $state('');", '<SearchField id="f" label={m.x()} bind:value={query} />']),
			['search-address']
		);
		assert.deepEqual(
			rules([
				'let query = $state(addressQuery());',
				'<SearchField id="f" label={m.x()} bind:value={query} />'
			]),
			[]
		);
		assert.deepEqual(
			rules([
				"let query = $state('');",
				'<SearchField',
				'  address={false}',
				'  id="f"',
				'  bind:value={query}',
				'/>'
			]),
			[]
		);
	});

	// regression: two record lists were rows of a div, outside the shared table
	test('record-table: rows of a div.divide-y drawn in an each', () => {
		const rules = (body) =>
			checkSource('src/routes/a/ListTab.svelte', body.join('\n'))
				.map((f) => f.rule)
				.filter((r) => r === 'record-table');
		assert.deepEqual(
			rules(['<div class="divide-y">', '  {#each items as i (i.id)}', '  {/each}', '</div>']),
			['record-table']
		);
		// a scrolling box of choices, and rows that are not a loop
		assert.deepEqual(
			rules([
				'<div class="h-56 divide-y overflow-y-auto">',
				'  {#each items as i (i.id)}',
				'  {/each}',
				'</div>'
			]),
			[]
		);
		assert.deepEqual(rules(['<div class="divide-y">', '  <SettingRow />', '</div>']), []);
		assert.deepEqual(
			rules([
				'<div class="divide-y">',
				'  {#each flags as f (f.id)}',
				'    <SwitchRow />',
				'  {/each}',
				'</div>'
			]),
			[]
		);
	});

	test('regression: nested braces in a message call are not ui-literal', () => {
		const line = '<title>{m.page_title({ section, app: name })}</title>';
		assert.deepEqual(checkSource('src/routes/a/+layout.svelte', line), []);
		assert.deepEqual(
			checkSource('src/routes/a/+layout.svelte', '<p>{m.x({ a: { b: 1 } })} Kaydet</p>').map(
				(f) => f.rule
			),
			['ui-literal']
		);
	});

	test('record-table: ul without divide-y is fine; allow comment silences it', () => {
		assert.deepEqual(checkSource('src/a.svelte', '<ul class="grid gap-2">{m.a()}</ul>'), []);
		assert.deepEqual(
			checkSource(
				'src/a.svelte',
				'<!-- dup-check: allow record-table -->\n<ul class="divide-y"></ul>'
			),
			[]
		);
	});

	test('class-const: one token, non-const, and template literal cases', () => {
		assert.deepEqual(
			checkSource('src/a.svelte', "<script>\n  const one = 'rounded';\n</script>"),
			[]
		);
		assert.deepEqual(
			checkSource('src/a.svelte', "<script>\n  let two = 'px-4 rounded';\n</script>"),
			[]
		);
		assert.deepEqual(
			checkSource('src/a.svelte', '<script>\n  const t = \x60px-4 rounded\x60;\n</script>').map(
				(f) => [f.rule, f.line]
			),
			[['class-const', 2]]
		);
		assert.deepEqual(
			checkSource('src/a.svelte', "<script>\n  const url = 'https://x.io/a-b';\n</script>"),
			[]
		);
	});

	test('checkbox-label: plain label, or Checkbox without a label wrapper, is fine', () => {
		assert.deepEqual(
			checkSource('src/a.svelte', '<label class="x">{m.name()}</label>').map((f) => f.rule),
			['label-wrapper']
		);
		assert.deepEqual(
			checkSource('src/a.svelte', '<Checkbox bind:checked={x} label={m.a()} />'),
			[]
		);
	});

	test('lonely-form: two controls, type="button" only, or a non-single control are fine', () => {
		const form = (...body) => ['<form>', ...body, '</form>'].join('\n');
		assert.deepEqual(
			checkSource(
				'src/a.svelte',
				form('<Checkbox />', '<Input />', '<Button type="submit">{m.a()}</Button>')
			),
			[]
		);
		assert.deepEqual(
			checkSource('src/a.svelte', form('<Checkbox />', '<Button type="button">{m.a()}</Button>')),
			[]
		);
		assert.deepEqual(checkSource('src/a.svelte', form('<Checkbox />')), []);
	});

	test('field-row: a button beside a field with help text must use the action snippet', () => {
		const row = (field) =>
			[
				'<div class="flex items-end gap-2">',
				'	<div class="flex-1">',
				`		${field}`,
				'	</div>',
				'	<LoadingButton type="button">{m.b()}</LoadingButton>',
				'</div>'
			].join('\n');
		const rules = (text) => checkSource('src/a.svelte', text).map((f) => f.rule);
		assert.deepEqual(rules(row('<TextField label={m.a()} help={m.h()} />')), ['field-row']);
		assert.deepEqual(rules(row('<SelectField label={m.a()} />')), []);
	});

	test('literal text inside a script block is not ui-literal', () => {
		const lines = ['<script>', "  const s = '<p>Kaydet</p>';", '</script>'];
		assert.deepEqual(checkSource('src/a.svelte', lines.join('\n')), []);
	});

	test('os-specific: one system belongs to agent/src/os', () => {
		const rules = (path, text) => checkOsWords(path, text).map((f) => f.rule);
		const call = "await exec('apt-get', ['update']);";
		assert.deepEqual(rules('agent/src/ops/a.ts', call), ['os-specific']);
		assert.deepEqual(rules('agent/src/ops/a.ts', "read('/etc/apt/x')"), ['os-specific']);
		assert.deepEqual(rules('agent/src/os/apt.ts', call), []);
		assert.deepEqual(rules('agent/src/ops/a.ts', '// apt-get, on Ubuntu'), []);
		const text = (value) => checkMessageKeys('messages/tr.json', `\t"a": "${value}"`).length;
		assert.equal(text("Ubuntu'nun yamaları"), 1);
		assert.equal(text('Sistemin yamaları'), 0);
	});

	test('bare-poll: a page asks again only while somebody looks at it', () => {
		const rules = (path, text) => checkBarePolls(path, text).map((f) => f.rule);
		const bare = 'const t = setTimeout(() => void invalidate(REFRESH.backups), 3000);';
		assert.deepEqual(rules('src/routes/(app)/backups/+page.svelte', bare), ['bare-poll']);
		assert.deepEqual(rules('src/lib/a.svelte', 'timer = setTimeout(() => void poll(id), 2000);'), [
			'bare-poll'
		]);
		assert.deepEqual(rules('src/lib/a.ts', 'setInterval(() => void invalidateAll(), 5000);'), [
			'bare-poll'
		]);
		assert.deepEqual(
			rules('src/lib/a.svelte', 'cancel = laterVisible(() => void poll(id), 2000);'),
			[]
		);
		assert.deepEqual(rules('src/lib/visible.ts', bare), []);
		assert.deepEqual(rules('src/lib/server/a.ts', bare), []);
		assert.deepEqual(rules('src/lib/a.svelte', 'setTimeout(() => (open = false), 300);'), []);
	});

	test('own-lookup: names are resolved and servers asked in one place', () => {
		const rules = (path, text) => checkOwnLookups(path, text).map((f) => f.rule);
		const dns = "import { lookup } from 'node:dns/promises';";
		assert.deepEqual(rules('src/lib/server/vpn/endpoint.ts', dns), ['own-lookup']);
		assert.deepEqual(rules('src/routes/api/x/+server.ts', "await fetch('https://a.test/x');"), [
			'own-lookup'
		]);
		assert.deepEqual(rules('src/lib/server/a.ts', 'await fetch(new URL(path, base));'), [
			'own-lookup'
		]);
		assert.deepEqual(rules('src/lib/server/platform/names.ts', dns), []);
		assert.deepEqual(rules('src/lib/server/platform/safe-fetch.ts', dns), []);
		assert.deepEqual(rules('src/lib/server/a.spec.ts', dns), []);
		assert.deepEqual(rules('src/lib/server/a.ts', 'await safeFetch(url, {});'), []);
		assert.deepEqual(rules('src/lib/server/a.ts', 'return this.fetch(false, args);'), []);
		assert.deepEqual(rules('src/lib/a.ts', "await fetch('/api/x');"), []);
	});

	test('early-load: what few servers use is not loaded with the panel', () => {
		const rules = (path, text) => checkEarlyLoads(path, text).map((f) => f.rule);
		assert.deepEqual(rules('src/lib/server/a.ts', "import nodemailer from 'nodemailer';"), [
			'early-load'
		]);
		assert.deepEqual(rules('src/lib/server/a.ts', "import { sendNotification } from 'web-push';"), [
			'early-load'
		]);
		assert.deepEqual(
			rules('src/lib/server/a.ts', "import type { Client } from 'acme-client';"),
			[]
		);
		assert.deepEqual(rules('src/lib/server/a.ts', "const acme = await import('acme-client');"), []);
		assert.deepEqual(rules('src/lib/server/a.spec.ts', "import acme from 'acme-client';"), []);
	});

	// regression: one constant brought the agent's whole op table into the browser
	test('op-table: a page takes only types from the agent’s op table', () => {
		const rules = (path, text) => checkOpTable(path, text).map((f) => f.rule);
		const value = "import { FS_SORT_MAX, type FsEntry } from '#lib/shared/agent/ops.js';";
		assert.deepEqual(rules('src/lib/components/files/FileManager.svelte', `\t${value}`), [
			'op-table'
		]);
		assert.deepEqual(rules('src/lib/remote-disks.ts', value), ['op-table']);
		assert.deepEqual(
			rules('src/lib/remote-disks.ts', "import type { FsEntry } from '#lib/shared/agent/ops.js';"),
			[]
		);
		assert.deepEqual(
			rules('src/lib/x.ts', "import { type FsEntry, type A } from '#lib/shared/agent/ops.js';"),
			[]
		);
		for (const server of [
			'src/lib/server/host/files.ts',
			'src/routes/(app)/files/+page.server.ts',
			'src/routes/api/files/list/+server.ts',
			'src/lib/shared/stats.ts',
			'src/lib/files.spec.ts'
		])
			assert.deepEqual(rules(server, value), []);
	});

	test('long-file: a file past the limit has a reason, and no reason outlives its file', () => {
		const files = new Map([
			['src/a.ts', 'x\n'.repeat(6)],
			['src/b.ts', 'x\n'.repeat(6)],
			['src/c.ts', 'x\n'.repeat(5)],
			['src/a.spec.ts', 'x\n'.repeat(9)]
		]);
		const reasons = { 'src/b.ts': 'one list', 'src/c.ts': 'was long', 'src/gone.ts': 'one list' };
		assert.deepEqual(
			checkLongFiles(files, reasons, 5).map((f) => f.path),
			['src/a.ts', 'src/c.ts', 'src/gone.ts']
		);
		// however good the reason: past 1.6 times the limit the entry says how long it may get
		const long = new Map([['src/b.ts', 'x\n'.repeat(9)]]);
		assert.equal(checkLongFiles(long, { 'src/b.ts': 'one list' }, 5).length, 1);
		assert.deepEqual(checkLongFiles(long, { 'src/b.ts': [9, 'one list'] }, 5), []);
	});

	test('guard-table: every guard is in the table, and none that is gone', () => {
		const doc = '| Mail | `inMailTurn` (`mail/turn.ts`) |\n| Gone | `held` (`old.ts`) |\n';
		const files = new Map([
			['src/lib/server/mail/turn.ts', 'const inMailTurn = oneAtATime();\n'],
			['src/lib/server/new.ts', 'const turns = keyedTurns();\n'],
			['src/lib/server/new.spec.ts', 'const turns = keyedTurns();\n']
		]);
		assert.deepEqual(
			checkGuardTable(files, doc).map((f) => f.path),
			['src/lib/server/new.ts', 'docs/DEVELOPMENT.md']
		);
	});

	test('process-turn: a process changes only in the turn of its app', () => {
		const table = [
			'src/lib/server/apps/app-turn.ts',
			"\t'pm2.start': 'turn',\n\t'pm2.list': 'reads'\n"
		];
		const found = checkPm2Turns(
			new Map([
				table,
				['src/a.ts', "x;\nawait agent.call(\n\t'pm2.start', {});\nagent.call('pm2.list', {});\n"],
				['src/a.spec.ts', "agent.call('pm2.start', {});\n"]
			])
		);
		assert.deepEqual(
			found.map((f) => [f.path, f.line]),
			[['src/a.ts', 2]]
		);
		// a table written another way must not leave the rule with nothing to look for
		assert.equal(checkPm2Turns(new Map([[table[0], 'const x = 1;']])).length, 1);
	});

	test('fake-branch: a branch for the browser tests is counted, and the count only goes down', () => {
		const files = new Map([
			['src/a.ts', 'if (fake()) return;\n// not fake() here\n'],
			['src/b.ts', 'if (fake()) return;\n'],
			['src/c.ts', 'const x = 1;\n'],
			['src/a.spec.ts', 'fake();\n']
		]);
		const may = {
			'src/b.ts': [1, 'the internet'],
			'src/c.ts': [1, 'a clock'],
			'src/d.ts': [1, 'x']
		};
		assert.deepEqual(
			checkFakeBranches(files, may).map((f) => f.path),
			['src/a.ts', 'src/c.ts', 'src/d.ts']
		);
	});

	test('folder-pair: folders that load each other are listed, and the list only gets shorter', () => {
		const at = (p) => `src/lib/server/${p}.ts`;
		const files = new Map([
			[at('a/one'), "import { two } from '#lib/server/b/two.js';\n"],
			[at('b/two'), "import { x } from '../a/x.js';\n"],
			[at('a/x'), "import type { C } from '../c/c.js';\n"],
			[at('c/c'), "import { x } from '../a/x.js';\n"],
			// what only a test loads makes no pair
			[at('a/one.spec'), "import { c } from '../c/c.js';\n"]
		]);
		const said = (allowed) => checkFolderPairs(files, allowed).map((f) => f.message);
		assert.deepEqual(said(['a b']), []);
		assert.match(said([])[0], /^a and b load each other now/);
		assert.deepEqual(said(['a b', 'a c']), ['a c is no pair any more; take it out']);
	});

	test('lost-doc: a doc comment stands over what it describes', () => {
		const lines = (text) => checkLostDocs('src/lib/a.ts', text).map((f) => f.line);
		assert.deepEqual(lines('const x = 1;\n/** One. */\n/** Two. */\nconst y = 2;\n'), [2]);
		assert.deepEqual(lines('/**\n * One.\n */\n\n/** Two. */\nconst y = 2;\n'), [1]);
		assert.deepEqual(lines('/** One. */\nconst x = 1;\n/** Two. */\nconst y = 2;\n'), []);
		assert.deepEqual(lines('/** @typedef {number} N */\n/** Two. */\nconst y = 2;\n'), []);
	});

	// regression: the usage chart stayed on the app that was open before
	test('record-key: the page of one record starts its parts over for another record', () => {
		const rules = (path, text) => checkRecordKey(path, text).map((f) => f.rule);
		const page = 'src/routes/(app)/apps/[id]/+page.svelte';
		assert.deepEqual(rules(page, '<PageTabs>…</PageTabs>'), ['record-key']);
		assert.deepEqual(rules(page, '{#key data.app.id}<PageTabs>…</PageTabs>{/key}'), []);
		assert.deepEqual(rules('src/routes/(app)/apps/+page.svelte', '<PageTabs />'), []);
		assert.deepEqual(rules('src/routes/(app)/apps/[id]/UsageTab.svelte', '<Chart />'), []);
	});

	// regression: "Yeniden başlat" of a stack opened a question, without the dots that say so
	test('menu-dots: an entry of a row menu that opens a window ends with dots', () => {
		const texts = JSON.stringify({ plain: 'Yeniden başlat', dots: 'Sil…' });
		const found = (item) =>
			checkMenuDots(new Map([['src/A.svelte', `<RowMenu>\n${item}\n</RowMenu>`]]), texts).map(
				(f) => `${f.line}:${f.rule}`
			);
		const item = (key, does) =>
			`<RowMenuItem\n\tlabel={m.${key}()}\n\tonselect={() => ${does}}\n/>`;
		assert.deepEqual(found(item('plain', "(active = { kind: 'x' })")), ['2:menu-dots']);
		assert.deepEqual(found(item('plain', '(open = true)')), ['2:menu-dots']);
		assert.deepEqual(found(item('dots', "(active = { kind: 'x' })")), []);
		assert.deepEqual(found(item('plain', 'restart(row)')), []);
	});

	// regression: an alert said "volume" where the glossary's term is "birim"
	test('glossary: the foreign words it rules out are not in the Turkish texts', () => {
		const glossary = [
			'| Terim | Anlamı | Kullanılmayan |',
			'| --- | --- | --- |',
			'| birim | Docker depolaması. | volume, hacim |',
			'| dosya düğümü | Dosya kaydı. | inode (kendi başına), uptime |',
			'| mağaza uygulaması | Mağazadan kurulan. | eklenti, paket |'
		].join('\n');
		assert.deepEqual(
			foreignTerms(glossary).map((t) => t.word),
			['volume', 'hacim', 'inode', 'uptime']
		);
		const found = (messages) =>
			checkGlossary(glossary, JSON.stringify(messages, null, '\t')).map(
				(f) => `${f.line}:${f.message}`
			);
		assert.deepEqual(found({ ok: 'Birim silindi', bad: "Veriler {volume} volume'ünde duruyor" }), [
			'3:"volume" in bad: the glossary\'s term is "birim"'
		]);
		// regression: a window said "Konteynerler": neither the plural nor a capital was seen
		assert.equal(found({ bad: 'Volumeler', worse: 'Eski hacimleri sil' }).length, 2);
		// a placeholder, a path, a gloss in brackets, a quoted command and another concept's word
		assert.deepEqual(
			found({
				a: 'Veriler {volume} biriminde',
				b: 'Örnek: /volume1/yedek',
				c: 'Dosya düğümü (inode) kalmadı',
				d: '“docker volume ls” komutunu çalıştırın',
				e: '3 paket güncellendi',
				f: 'Uptime Kuma'
			}),
			[]
		);
		assert.deepEqual(
			found({
				many: [{ match: { 'n=one': '{n} hacim', 'n=*': '{n} birim' } }]
			}),
			['2:"hacim" in many: the glossary\'s term is "birim"']
		);
		const doc = [
			"Yığın ve volume'u kaydedilir",
			'İki aşamalı doğrulamayı kapatın',
			'`docker volume ls` ve (volume) sayılmaz',
			'```',
			'volume',
			'```',
			'[birim](docs/volume.md)'
		].join('\n');
		assert.deepEqual(
			checkGlossaryDoc(glossary, 'README.md', doc).map((f) => `${f.line}:${f.rule}`),
			['1:glossary', '2:glossary']
		);
	});

	test('loose-rename: a file put in place by hand is not on the disk after a power cut', () => {
		const rules = (path, text) => checkDurableWrites(path, text).map((f) => f.rule);
		assert.deepEqual(rules('agent/src/ops/a.ts', 'await rename(tmp, path);'), ['loose-rename']);
		assert.deepEqual(rules('agent/src/a.ts', 'await rename(`${path}.tmp`, path);'), [
			'loose-rename'
		]);
		assert.deepEqual(rules('agent/src/os/system-file.ts', 'await rename(tmp, path);'), []);
		assert.deepEqual(rules('agent/src/ops/a.test.ts', 'await rename(tmp, path);'), []);
		assert.deepEqual(rules('agent/src/ops/a.ts', 'await rename(from, to);'), []);
		assert.deepEqual(rules('src/lib/a.ts', 'await rename(tmp, path);'), []);
	});

	test('unit-state: how a unit stands is asked in one place', () => {
		const rules = (path) =>
			checkUnitState(path, "await exec('systemctl', ['is-active', 'ssh'], { okCodes: [0, 3] });")
				.length;
		assert.equal(rules('agent/src/ops/a.ts'), 1);
		assert.equal(rules('agent/src/os/units.ts'), 0);
		const broken =
			"await exec(\n\t'systemctl',\n\t[\n\t\t'show',\n\t\tunit\n\t]\n);\nawait ctl(['is-active', unit]);";
		assert.equal(checkUnitState('agent/src/ops/a.ts', broken).length, 2);
		assert.equal(rules('agent/src/ops/a.test.ts'), 0);
	});

	test('own-envelope: who, where and the shape of an answer come from one file', () => {
		const lines = (path, text) => checkEnvelopes(path, text).map((f) => f.line);
		const at = 'src/lib/server/x/actions.ts';
		const audit = "\n\taudit(\n\t\tsignedIn(event).username,\n\t\t'x.y'\n\t);";
		assert.deepEqual(lines(at, audit), [2]);
		assert.deepEqual(
			lines(at, "audit(actor, 'x.y', id, undefined, event.getClientAddress());"),
			[1]
		);
		assert.deepEqual(lines(at, 'type Outcome =\n\t| { kind: string; ok: true }'), [1]);
		assert.deepEqual(
			lines(at, "auditBy(event, 'x.y', id);\naudit(HOOK, 'x.y', id, {}, ip, db);"),
			[]
		);
		assert.deepEqual(lines(at, "type Outcome = 'there' | 'back';"), []);
		assert.deepEqual(lines('src/lib/server/platform/action-kit.ts', audit), []);
	});

	test('partial-agent: a real test loads every operation of the agent', () => {
		const rules = (path, text) => checkWholeAgent(path, text).map((f) => f.rule);
		const at = 'e2e-real/a.real.spec.ts';
		// regression: `restic.dir.sizes` moved to a file of its own, and the full-disk test met unknown_op
		assert.deepEqual(rules(at, "import '../agent/src/ops/restic.js';"), ['partial-agent']);
		assert.deepEqual(rules(at, "	await import('../agent/src/ops/fs.js');"), ['partial-agent']);
		assert.deepEqual(rules(at, "	await import('../agent/src/ops/all.js');"), []);
		assert.deepEqual(rules(at, "import { runStep } from '../agent/src/ops/jobs.js';"), []);
		assert.deepEqual(rules('agent/src/a.ts', "import './ops/fs.js';"), []);
	});

	// regression: the panel read the made-up Docker of the browser tests at every start
	test('fake-import: a stand-in is loaded where it is used, not with the module', () => {
		const rules = (path, text) => checkFakeImports(path, text).map((f) => f.line);
		const at = 'src/lib/server/a.ts';
		const line = "import { fakePortTaken } from '#lib/server/docker/docker-fake.js';";
		assert.deepEqual(rules(at, `const a = 1;\n${line}\n`), [2]);
		assert.deepEqual(rules(at, "import {\n	a\n} from './fake-source.js';"), [1]);
		assert.deepEqual(
			rules(at, "import { x } from './b.js';\nconst f = () => import('./docker-fake.js');"),
			[]
		);
		assert.deepEqual(rules(at, "import type { F } from './docker-fake.js';"), []);
		assert.deepEqual(rules(at, "import { fake } from '#lib/server/fake.js';"), []);
		assert.deepEqual(rules(at, `// dup-check: allow fake-import\n${line}`), []);
		assert.deepEqual(rules('src/lib/server/a.spec.ts', line), []);
	});

	// regression: "Close" and "Sidebar" were read out to those who use the panel in Turkish
	test('ui-literal reads the parts of the kit too, and nothing else does', () => {
		const at = 'src/lib/components/ui/sheet/sheet-content.svelte';
		const rules = (text) => checkSource(at, text).map((f) => f.rule);
		assert.deepEqual(rules('<span class="sr-only">Close</span>'), ['ui-literal']);
		assert.deepEqual(rules('<nav aria-label="breadcrumb"></nav>'), ['ui-literal']);
		assert.deepEqual(rules('<button class="text-white">{m.dialog_close()}</button>'), []);
	});

	test('test-twin: a helper of the browser tests is written once', () => {
		const rules = (files) => checkTestTwins(new Map(files)).map((f) => `${f.path} ${f.rule}`);
		const wide = 'const isPhone = (t: TestInfo) => t.project.name === "phone";\n';
		const menu = 'async function rowMenu(page: Page) {\n\tawait page.click();\n}\n';
		assert.deepEqual(
			rules([
				['e2e/a.e2e.ts', wide + menu],
				['e2e/b.e2e.ts', menu + wide]
			]),
			['e2e/b.e2e.ts test-twin', 'e2e/b.e2e.ts test-twin']
		);
		const shared = `export ${wide}`;
		assert.deepEqual(
			rules([
				['e2e/fixtures.ts', shared],
				['e2e/a.e2e.ts', wide]
			]).length,
			1
		);
		// the same name for another thing, and one in a folder of its own, stay
		assert.deepEqual(
			rules([
				['e2e/a.e2e.ts', wide],
				['e2e/b.e2e.ts', wide.replace('phone', 'x')]
			]),
			[]
		);
		assert.deepEqual(
			rules([
				['e2e/a.e2e.ts', wide],
				['e2e-live/a.ts', wide]
			]),
			[]
		);
	});

	test('notice-literal: notifications and their reasons come from messages', () => {
		const rules = (path, text) => checkNoticeText(path, text).map((f) => f.rule);
		const at = 'src/lib/server/notify/index.ts';
		// regression: the channel test went out in English whatever the notification language was
		assert.deepEqual(rules(at, "	title: 'Test notification',"), ['notice-literal']);
		assert.deepEqual(rules(at, 'error: `no answer within ${s} s`'), ['notice-literal']);
		assert.deepEqual(rules(at, "error: say('no_answer_within', { seconds })"), []);
		assert.deepEqual(rules(at, 'error: `HTTP ${res.status} ${res.text}`'), []);
		assert.deepEqual(
			rules('src/lib/server/notify/index.spec.ts', "title: 'Test notification'"),
			[]
		);
		assert.deepEqual(rules(at, 'fire(kind, id, { title: `${name} down` });'), ['notice-literal']);
		const other = 'src/lib/server/sites/sites.ts';
		assert.deepEqual(rules(other, "error: 'two words'"), []);
		assert.deepEqual(rules(other, "fire('site.down', id, {\n	severity,\n	title: `down`\n});"), [
			'notice-literal'
		]);
		assert.deepEqual(rules(other, "resolve('site.down', id, { title: say('up') }, { db });"), []);
	});

	// regression: three removals named no `secure`; on plain http the cookies stayed
	test('cookie-options: cookies are written and removed in one place', () => {
		const rules = (path, text) => checkCookies(path, text).map((f) => f.rule);
		const at = 'src/lib/server/auth/login.ts';
		assert.deepEqual(rules(at, "ctx.cookies.delete(LOGIN_COOKIE, { path: '/' });"), [
			'cookie-options'
		]);
		assert.deepEqual(rules(at, 'cookies.set(NAME, value, cookieOptions());'), ['cookie-options']);
		assert.deepEqual(rules('src/lib/Menu.svelte', 'document.cookie = `a=${b}; path=/`;'), [
			'cookie-options'
		]);
		assert.deepEqual(rules(at, 'dropCookie(ctx.cookies, LOGIN_COOKIE);'), []);
		assert.deepEqual(rules(at, 'const token = event.cookies.get(SESSION_COOKIE);'), []);
		assert.deepEqual(rules('src/lib/server/auth/cookies.ts', 'cookies.delete(name, o);'), []);
		assert.deepEqual(rules('src/lib/server/auth/login.spec.ts', 'cookies.delete(name);'), []);
	});

	// regression: five API routes took parameters nobody knows in silence
	test('strict-input: an API route reads its query and body through a strict schema', () => {
		const rules = (path, text) => checkLooseSchemas(path, text).map((f) => `${f.rule}:${f.line}`);
		const at = 'src/routes/api/git/branches/+server.ts';
		assert.deepEqual(rules(at, 'const query = z.object({ account: z.string() });'), [
			'strict-input:1'
		]);
		assert.deepEqual(rules(at, 'const query = z.object({ account: z.string() }).strict();'), []);
		const spread = [
			'const query = z',
			'\t.object({',
			'\t\ta: z.string().regex(/\\)/),',
			'\t})',
			'\t.strict();'
		];
		assert.deepEqual(rules(at, spread.join('\n')), []);
		assert.deepEqual(rules(at, spread.slice(0, 4).join('\n') + ';'), ['strict-input:1']);
		// each of them: the one inside is a boundary too
		assert.deepEqual(
			rules(at, 'const body = z.object({ a: z.object({ b: z.string() }) }).strict();'),
			['strict-input:1']
		);
		assert.deepEqual(
			rules('src/lib/server/host/files.ts', 'const q = z.object({ a: z.string() });'),
			[]
		);
	});
});

describe('the checks of the whole project', () => {
	test('error-message: the words of an error come from one function', () => {
		const bad = 'const a = 1;\nconst t = err instanceof Error\n\t? err.message\n\t: String(err);\n';
		assert.deepEqual(
			checkErrorMessage('src/lib/a.ts', bad).map((f) => [f.rule, f.line]),
			[['error-message', 2]]
		);
		assert.deepEqual(checkErrorMessage('src/lib/shared/error-message.ts', bad), []);
	});

	test('signed-in and db-cast: neither the user nor a transaction is asserted', () => {
		const text = 'const a = locals.user!.id;\nkeep(tx as unknown as Db);\n';
		assert.deepEqual(
			checkHabits('src/lib/server/a.ts', text).map((f) => [f.rule, f.line]),
			[
				['signed-in', 1],
				['db-cast', 2]
			]
		);
		assert.deepEqual(checkHabits('src/lib/server/a.spec.ts', text), []);
	});

	test('report-tag: a comment gives the reason, not the report it came from', () => {
		const tag = (text) => checkReportTags('src/lib/a.ts', text).map((f) => f.line);
		assert.deepEqual(tag(['// audit', '2026-12-23: it was lost'].join(' ')), [1]);
		assert.deepEqual(tag(['x();\n * so it is kept (user', 'report)'].join(' ')), [2]);
		assert.deepEqual(tag('// before: it was lost\nconst audit = 2026;'), []);
	});

	test('hand-sleep: a wait is the one of node:timers/promises', () => {
		const text = 'await new Promise((r) => setTimeout(r, 5));\nawait sleep(5);';
		assert.deepEqual(
			checkHandSleep('src/lib/server/a.ts', text).map((f) => f.line),
			[1]
		);
		assert.deepEqual(checkHandSleep('src/lib/server/a.spec.ts', text), []);
		assert.deepEqual(checkHandSleep('src/lib/nav.ts', text), []);
	});

	test('unused: an export, a component and a message nobody names', () => {
		const files = new Map([
			[
				'src/lib/a.ts',
				'export const used = 1;\n// dead is said here\nexport const dead = 2;\nexport const inner = 3;\nconst b = inner;\n// dup-check: allow unused\nexport const kept = 4;\n'
			],
			['src/lib/a.spec.ts', "import { used } from './a.js';\nm.said();\n"],
			['src/lib/Gone.svelte', '<p></p>\n'],
			['src/routes/+page.svelte', "import Here from './Here.svelte';\n"],
			['src/routes/Here.svelte', '<p></p>\n'],
			['src/routes/+page.server.ts', 'export const load = () => ({});\n']
		]);
		const found = checkUnused(files, '{\n\t"$schema": "x",\n\t"said": "a",\n\t"silent": "b"\n}\n');
		assert.deepEqual(
			found.map((f) => [f.rule, f.path, f.line]),
			[
				['unused', 'src/lib/a.ts', 3],
				['unused', 'src/lib/Gone.svelte', 1],
				['unused', 'messages/tr.json', 4]
			]
		);
	});

	test('undeclared-package: a package that only came with another one', () => {
		const files = new Map([
			[
				'src/lib/E.svelte',
				"import x from '#lib/x.js';\nimport { y } from '@a/view';\nconst z = await import('zod/v4');\nimport fs from 'node:fs';\nimport 'left/style.css';\n"
			]
		]);
		assert.deepEqual(
			checkPackages(files, '{"dependencies":{"zod":"4"}}').map((f) => [
				f.line,
				f.message.split(' ')[0]
			]),
			[
				[2, '@a/view'],
				[5, 'left']
			]
		);
	});

	test('import-cycle: modules that load each other, named once; a type is no load', () => {
		const files = new Map([
			['src/lib/a.ts', "import { b } from '#lib/b.js';\n"],
			['src/lib/b.ts', "// b\nimport {\n\tc\n} from './c.js';\nexport * from './d.js';\n"],
			['src/lib/c.ts', "import { a } from './a.js';\n"],
			['src/lib/d.ts', "import type { b } from './b.js';\nimport { type c } from './c.js';\n"],
			['src/lib/a.spec.ts', "import { a } from './a.js';\n"]
		]);
		assert.deepEqual(
			checkLoads(files).map((f) => [f.rule, f.path, f.line, f.message]),
			[
				[
					'import-cycle',
					'src/lib/c.ts',
					1,
					'src/lib/a.ts > src/lib/b.ts > src/lib/c.ts > src/lib/a.ts'
				]
			]
		);
	});

	test('agent-imports: the agent loads nothing of the panel but src/lib/shared', () => {
		const files = new Map([
			[
				'agent/src/x.ts',
				"import { a } from '../../src/lib/shared/a.ts';\nimport { b } from '../../src/lib/b.ts';\n"
			],
			['src/lib/shared/a.ts', ''],
			['src/lib/b.ts', '']
		]);
		assert.deepEqual(
			checkLoads(files).map((f) => [f.rule, f.line]),
			[['agent-imports', 2]]
		);
	});

	test('server-imports: the server loads no state of a page, over other files either', () => {
		const files = new Map([
			[
				'src/lib/server/x.ts',
				"import { a } from '#lib/a.js';\nimport { REFRESH } from '#lib/r.js';\n"
			],
			['src/lib/a.ts', "import { track } from '#lib/loading.svelte.js';\n"],
			['src/lib/r.ts', "import type { T } from '#lib/loading.svelte.js';\n"],
			['src/lib/loading.svelte.ts', ''],
			['src/routes/p/+page.server.ts', "import { d } from '#lib/datetime-prefs.svelte.js';\n"],
			['src/lib/datetime-prefs.svelte.ts', '']
		]);
		assert.deepEqual(
			checkLoads(files).map((f) => [f.path, f.rule, f.line]),
			[['src/lib/server/x.ts', 'server-imports', 1]]
		);
	});

	test('folder-direction: what every folder uses loads no topic, but may raise an alert', () => {
		const files = new Map([
			[
				'src/lib/server/platform/a.ts',
				"import { fire } from '#lib/server/notify/events.js';\nimport { x } from '#lib/server/apps/x.js';\n"
			],
			['src/lib/server/notify/events.ts', "import { x } from '#lib/server/apps/x.js';\n"],
			['src/lib/server/apps/x.ts', '']
		]);
		assert.deepEqual(
			checkLoads(files).map((f) => [f.path, f.rule, f.line]),
			[['src/lib/server/platform/a.ts', 'folder-direction', 2]]
		);
	});
});
