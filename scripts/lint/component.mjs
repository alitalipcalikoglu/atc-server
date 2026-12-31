// The rules of one component or page that look at a whole tag or form.
import { norm, allowed, tagAt } from './text.mjs';

// record-key: the page of one record (a route with a [parameter]) wraps its parts in {#key}. Going
// from one record to another on the same route keeps the components: a chart went on showing the
// app before, a form its text. With the key they start over.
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

// danger-direct: the click of a DangerIconButton only opens the confirm (it sets a state). The
// component leaves the question to its caller, and one caller sent the removal from the click
// itself. An action that asks by itself is a ConfirmButton with an icon.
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

// icon-twice: two actions of one component that do different things do not carry the same icon: the
// card of the package updates had the same two arrows for "read this again" and "ask the package
// servers". Those arrows belong to RefreshButton alone, as nearly every card has one of those, often
// from another file than its other buttons.
export function checkIconTwice(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.endsWith('components/app/RefreshButton.svelte')) return [];
	const out = [];
	const lines = text.split('\n');
	const lineOf = (at) => text.slice(0, at).split('\n').length;
	const report = (at, message) => {
		const line = lineOf(at);
		if (!allowed(lines, line - 1, 'icon-twice'))
			out.push({ path, line, rule: 'icon-twice', message });
	};
	const refresh = /^\s*import \w+ from '@lucide\/svelte\/icons\/refresh-cw'/m.exec(text);
	if (refresh)
		report(
			refresh.index + refresh[0].indexOf('import'),
			'these arrows mean "Refresh" and belong to RefreshButton; another action takes another icon'
		);
	const icons = new Map(
		[...text.matchAll(/import (\w+) from '@lucide\/svelte\/icons\/([\w-]+)'/g)].map((m) => [
			m[1],
			m[2]
		])
	);
	const seen = new Map();
	for (const m of text.matchAll(/<(?:\w*Button|\w*Item|ConfirmForm)(?=[\s>/])/g)) {
		const tag = tagAt(text, m.index);
		const icon = icons.get(/\bicon(?:Component)?=\{(\w+)\}/.exec(tag)?.[1]);
		const name = /\blabel=\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/.exec(tag)?.[1];
		// (the bin means the same everywhere: what stands beside it goes)
		if (!icon || !name || icon === 'trash-2') continue;
		const words = [...name.matchAll(/\bm\.(\w+)/g)].map((x) => x[1]).join(' ') || name;
		const other = seen.get(icon);
		if (other && other !== words)
			report(m.index, `the icon ${icon} stands for "${other}" in this component already`);
		else seen.set(icon, words);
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

// new-password: a password that is being chosen is asked for twice, and every password can be looked
// at while it is typed. Both live in one place each; a field of its own has neither.
const PASSWORD_PARTS =
	/\/components\/app\/(?:PasswordInput|NewPasswordFields|SecretField)\.svelte$/;
export function checkNewPassword(path, text) {
	const p = norm(path);
	if (!p.endsWith('.svelte') || p.includes('/components/ui/') || PASSWORD_PARTS.test(p)) return [];
	return [
		...text.matchAll(/autocomplete="new-password"|<(?:Input|input)\s[^>]*type="password"/g)
	].map((m) => ({
		path,
		line: text.slice(0, m.index).split('\n').length,
		rule: 'new-password',
		message:
			'a new password goes through NewPasswordFields (typed twice, can be shown), one that exists through TextField type="password" or SecretField'
	}));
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
