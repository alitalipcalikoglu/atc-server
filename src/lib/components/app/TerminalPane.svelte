<script lang="ts">
	// The xterm surface shared by the terminal page and the container console: it owns the
	// terminal instance and addons, the parent owns the TerminalClient and decides what to open.
	import { onMount } from 'svelte';
	import type { Terminal } from '@xterm/xterm';
	import type { FitAddon } from '@xterm/addon-fit';
	import { openUnderCsp } from '#lib/xterm-csp.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { TerminalClient, TerminalPaneApi } from '#lib/terminal-client.svelte.js';

	let {
		client,
		onready,
		testid = 'terminal',
		class: className = ''
	}: {
		client: TerminalClient;
		/** Called once the terminal is mounted and sized; open the first shell here. */
		onready: (api: TerminalPaneApi) => void;
		testid?: string;
		class?: string;
	} = $props();

	let host = $state<HTMLDivElement | null>(null);
	let term: Terminal | null = null;
	let fit: FitAddon | null = null;

	onMount(() => {
		let disposed = false;
		let observer: ResizeObserver | null = null;
		void (async () => {
			// xterm touches `window` on import, so it is loaded only in the browser; its stylesheet
			// comes with it, so pages that only might open a terminal never fetch either.
			const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
				import('@xterm/xterm'),
				import('@xterm/addon-fit'),
				import('@xterm/addon-web-links'),
				import('@xterm/xterm/css/xterm.css')
			]);
			if (disposed || !host) return;
			term = new Terminal({
				cursorBlink: true,
				fontSize: 14,
				fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
				scrollback: 5000,
				// A terminal is a self-themed dark pane; the palette does not follow the app theme.
				theme: {
					background: '#111318',
					foreground: '#e6e8ee',
					cursor: '#e6e8ee',
					selectionBackground: '#3b4252'
				}
			});
			fit = new FitAddon();
			term.loadAddon(fit);
			term.loadAddon(new WebLinksAddon());
			const [opening, at] = [term, host];
			openUnderCsp(() => opening.open(at));
			term.onData((d) => client.input(d));
			term.onResize(({ cols, rows }) => client.resize(cols, rows));
			observer = new ResizeObserver(() => fit?.fit());
			observer.observe(host);
			const t = term;
			const f = fit;
			onready({
				write: (bytes) => t.write(bytes),
				size: () => {
					f.fit();
					return { cols: Math.max(10, t.cols), rows: Math.max(3, t.rows) };
				},
				reset: () => t.reset(),
				focus: () => t.focus()
			});
		})();
		return () => {
			disposed = true;
			observer?.disconnect();
			client.disconnect();
			term?.dispose();
		};
	});
</script>

<div
	bind:this={host}
	role="application"
	aria-label={m.terminal_aria()}
	data-testid={testid}
	class={['h-[60vh] min-h-64 w-full overflow-hidden rounded-lg bg-[#111318] p-2', className]}
></div>
