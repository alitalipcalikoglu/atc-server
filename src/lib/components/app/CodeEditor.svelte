<script lang="ts">
	import { cspNonce } from '#lib/csp-nonce.js';
	import { plainLineEnds, withLineEnds } from '#lib/line-ends.js';
	import { guardUnsaved } from '#lib/unsaved.js';
	// A code editor field (CodeMirror, loaded on demand): line numbers, highlighting for the given
	// language, theme colours. The value also sits in a hidden textarea under `name`, so a plain form
	// post carries it, and the editor content is labelled by the field label for assistive tech.
	import { onMount, untrack } from 'svelte';
	import type { EditorView } from '@codemirror/view';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		name,
		label,
		help,
		error,
		language = 'text',
		rows = 14,
		value = $bindable('')
	}: {
		id: string;
		name: string;
		label: string;
		help?: string;
		error?: string;
		language?: 'yaml' | 'text';
		rows?: number;
		value?: string;
	} = $props();

	let host: HTMLDivElement | undefined = $state();
	let view: EditorView | null = null;
	let ready = $state(false);
	// Text the user typed here and did not send yet: leaving the page asks first. Sending the
	// form it is in counts as saved; its own window closing takes the editor away with it.
	let typed = false;
	/** The text as it came from outside: its line ends are kept, the editor knows one kind only. */
	let given = untrack(() => value);
	onMount(() => {
		const form = host?.closest('form');
		const sent = (): void => {
			typed = false;
		};
		form?.addEventListener('submit', sent);
		const remove = guardUnsaved(() => typed);
		return () => {
			form?.removeEventListener('submit', sent);
			remove();
		};
	});

	onMount(() => {
		let cancelled = false;
		void (async () => {
			const [
				{ EditorView, keymap, lineNumbers, highlightActiveLine },
				{ EditorState, Transaction },
				lang,
				{ defaultKeymap, history, historyKeymap, indentWithTab },
				{ syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching },
				{ tags }
			] = await Promise.all([
				import('@codemirror/view'),
				import('@codemirror/state'),
				language === 'yaml' ? import('@codemirror/lang-yaml') : Promise.resolve(null),
				import('@codemirror/commands'),
				import('@codemirror/language'),
				import('@lezer/highlight')
			]);
			if (cancelled || !host) return;
			// the style sheets CodeMirror builds at runtime pass the CSP through the response nonce
			const nonce = cspNonce();
			const theme = EditorView.theme({
				'&': { fontSize: '0.875rem', minHeight: `${rows * 1.5}rem` },
				'.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.5' },
				'.cm-gutters': {
					backgroundColor: 'var(--muted)',
					color: 'var(--muted-foreground)',
					borderRight: '1px solid var(--border)'
				},
				'.cm-activeLine': { backgroundColor: 'color-mix(in oklch, var(--muted) 60%, transparent)' },
				'.cm-activeLineGutter': { backgroundColor: 'var(--muted)' },
				'&.cm-focused': { outline: 'none' },
				'.cm-content': { caretColor: 'var(--foreground)' },
				'.cm-cursor': { borderLeftColor: 'var(--foreground)' },
				'&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
					backgroundColor: 'color-mix(in oklch, var(--primary) 20%, transparent)'
				}
			});
			// The colours of the code are the theme's own, so they are readable in both themes.
			// CodeMirror's stock colours are made for a white page: dark blue on the dark theme's
			// background was unreadable (found by the sweep of the windows, 2026-12-25).
			const colours = HighlightStyle.define([
				{ tag: [tags.comment, tags.meta], color: 'var(--muted-foreground)' },
				{ tag: [tags.keyword, tags.operatorKeyword, tags.definitionKeyword], color: 'var(--info)' },
				{ tag: [tags.propertyName, tags.attributeName, tags.labelName], color: 'var(--info)' },
				{ tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--success)' },
				{ tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--warning)' },
				{ tag: tags.invalid, color: 'var(--destructive)' }
			]);
			view = new EditorView({
				parent: host,
				state: EditorState.create({
					doc: untrack(() => value),
					extensions: [
						lineNumbers(),
						highlightActiveLine(),
						history(),
						indentOnInput(),
						bracketMatching(),
						syntaxHighlighting(colours, { fallback: true }),
						keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
						...(lang ? [lang.yaml()] : []),
						...(nonce ? [EditorView.cspNonce.of(nonce)] : []),
						theme,
						EditorView.contentAttributes.of({
							'aria-labelledby': `${id}-label`,
							// said outright: the editor scrolls, and a checker that does not count an
							// editable region as reachable by keyboard reports the scroller
							tabindex: '0',
							...(error || help ? { 'aria-describedby': `${id}-${error ? 'error' : 'help'}` } : {}),
							'aria-invalid': error ? 'true' : 'false'
						}),
						EditorView.updateListener.of((u) => {
							if (!u.docChanged) return;
							value = withLineEnds(u.state.doc.toString(), given);
							// typed, pasted or cut by the user; a document put there from outside is not
							if (u.transactions.some((t) => t.annotation(Transaction.userEvent))) typed = true;
						})
					]
				})
			});
			ready = true;
		})();
		return () => {
			cancelled = true;
			view?.destroy();
			view = null;
		};
	});

	// an outside change (the dialog opens with another file) replaces the document
	$effect(() => {
		const next = value;
		if (!view) return;
		const current = view.state.doc.toString();
		const text = plainLineEnds(next);
		if (current === text) return;
		given = next;
		view.dispatch({ changes: { from: 0, to: current.length, insert: text } });
	});
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<!-- once the editor is up, the textarea is only the form carrier; the label names the editor -->
	<Label id="{id}-label" for={ready ? undefined : id}>{label}</Label>
	<div
		class={[
			'min-w-0 overflow-hidden rounded-md border bg-transparent shadow-xs',
			error ? 'border-destructive' : 'border-input'
		]}
		data-testid="code-editor"
		data-ready={ready}
	>
		<div bind:this={host} class="min-w-0"></div>
		{#if !ready}
			<!-- dup-check: allow raw-element -->
			<textarea
				{id}
				{name}
				{rows}
				class="w-full bg-transparent px-3 py-2 font-mono text-sm outline-none"
				bind:value
				spellcheck="false"></textarea>
		{:else}
			<!-- dup-check: allow raw-element -->
			<textarea {id} {name} class="sr-only" tabindex="-1" aria-hidden="true" bind:value></textarea>
		{/if}
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
</div>
