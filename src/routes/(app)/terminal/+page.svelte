<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import type { Terminal } from '@xterm/xterm';
	import type { FitAddon } from '@xterm/addon-fit';
	import TerminalIcon from '@lucide/svelte/icons/square-terminal';
	import XIcon from '@lucide/svelte/icons/x';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { actionUrl } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { postAction } from '#lib/post-action.js';
	import * as m from '#lib/paraglide/messages.js';
	import { TerminalClient, type TerminalStatus } from '#lib/terminal-client.svelte.js';
	import type { PageProps } from './$types';
	import '@xterm/xterm/css/xterm.css';

	let { data }: PageProps = $props();

	let host = $state<HTMLDivElement | null>(null);
	let term: Terminal | null = null;
	let fit: FitAddon | null = null;
	const client = new TerminalClient((bytes) => term?.write(bytes));

	const statusTone: Record<TerminalStatus, Tone> = {
		idle: 'muted',
		connecting: 'info',
		open: 'ok',
		closed: 'muted',
		error: 'err',
		exit: 'warn',
		gone: 'warn'
	};
	const statusText = $derived.by(() => {
		switch (client.status) {
			case 'connecting':
				return m.terminal_status_connecting();
			case 'open':
				return m.terminal_status_open();
			case 'error':
				return m.terminal_status_error();
			case 'exit':
				return m.terminal_status_exit({ code: String(client.exitCode ?? 0) });
			default:
				return m.terminal_status_closed();
		}
	});
	const active = $derived(client.status === 'open' || client.status === 'connecting');

	function size(): { cols: number; rows: number } {
		fit?.fit();
		return { cols: Math.max(10, term?.cols ?? 80), rows: Math.max(3, term?.rows ?? 24) };
	}

	function start(resume?: string): void {
		term?.reset();
		client.connect(size(), resume);
		term?.focus();
	}

	function closeSession(): void {
		client.close();
		void invalidateAll();
	}

	/** Closes every waiting (detached) shell; the one attached here and those open elsewhere stay. */
	async function closeOthers(): Promise<void> {
		const res = await postAction(actionUrl(page.url.search, 'closeAll'), {
			keep: active ? (client.sessionId ?? '') : ''
		});
		if (res.ok) toast.success(m.terminal_closed_all({ count: Number(res.data.count ?? 0) }));
		else toast.error(res.error);
	}

	const waiting = $derived(
		data.sessions.filter((s) => !s.attached && !(active && s.id === client.sessionId)).length
	);
	const sessionState = (s: (typeof data.sessions)[number]): { tone: Tone; text: string } =>
		active && s.id === client.sessionId
			? { tone: 'ok', text: m.terminal_session_here() }
			: s.attached
				? { tone: 'info', text: m.terminal_session_elsewhere() }
				: { tone: 'muted', text: m.terminal_session_detached() };

	/** Closes a listed shell without attaching to it first. */
	async function closeListed(id: string): Promise<void> {
		const res = await postAction(actionUrl(page.url.search, 'close'), { id });
		if (res.ok) toast.success(m.terminal_resume_closed());
		else toast.error(res.error);
	}

	// Once a connection settles the list has changed: the new shell is attached and the previous
	// one detaches when its socket closes, which lands a little later, so refresh twice.
	$effect(() => {
		if (client.status === 'open') {
			const timers = [300, 1500].map((ms) => setTimeout(() => void invalidateAll(), ms));
			return () => timers.forEach(clearTimeout);
		}
	});

	onMount(() => {
		let disposed = false;
		let observer: ResizeObserver | null = null;
		void (async () => {
			// xterm touches `window` on import, so it is loaded only in the browser.
			const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
				import('@xterm/xterm'),
				import('@xterm/addon-fit'),
				import('@xterm/addon-web-links')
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
			term.open(host);
			term.onData((d) => client.input(d));
			term.onResize(({ cols, rows }) => client.resize(cols, rows));
			observer = new ResizeObserver(() => fit?.fit());
			observer.observe(host);
			// The newest shell left open earlier comes back; "Yeni oturum" opens a fresh one.
			start(data.sessions[0]?.id);
		})();
		return () => {
			disposed = true;
			observer?.disconnect();
			client.disconnect();
			term?.dispose();
		};
	});
</script>

<PageTitle section={m.nav_terminal()} />

<PageHeader title={m.nav_terminal()}>
	{#snippet meta()}{m.terminal_desc()}{/snippet}
	{#snippet actions()}
		<StatusBadge tone={statusTone[client.status]} text={statusText} />
		<Button variant={active ? 'secondary' : 'default'} onclick={() => start()}>
			{m.terminal_new()}
		</Button>
		{#if active}
			<ConfirmButton
				label={m.terminal_close()}
				title={m.terminal_close_title()}
				description={m.terminal_close_desc()}
				confirmLabel={m.terminal_close_confirm()}
				onconfirm={closeSession}
			/>
		{/if}
	{/snippet}
</PageHeader>

{#if client.status === 'error'}
	<Alert.Root variant="destructive">
		<Alert.Description>
			{m.terminal_error_prefix({ message: client.error ?? '' })}
		</Alert.Description>
	</Alert.Root>
{:else if client.status === 'gone'}
	<Alert.Root>
		<Alert.Description>{m.terminal_gone()}</Alert.Description>
	</Alert.Root>
{/if}

<div
	bind:this={host}
	role="application"
	aria-label={m.terminal_aria()}
	data-testid="terminal"
	class="h-[60vh] min-h-64 w-full overflow-hidden rounded-lg bg-[#111318] p-2"
></div>

{#if data.sessions.length}
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.terminal_resume_title()}</h2></Card.Title>
			<Card.Description>{m.terminal_resume_desc()}</Card.Description>
			{#if waiting > 0}
				<Card.Action>
					<ConfirmButton
						label={m.terminal_close_all()}
						title={m.terminal_close_all_title()}
						description={m.terminal_close_all_desc({ count: waiting })}
						confirmLabel={m.terminal_close_confirm()}
						onconfirm={closeOthers}
					/>
				</Card.Action>
			{/if}
		</Card.Header>
		<Card.Content>
			<Table.Root aria-label={m.terminal_resume_title()}>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.terminal_resume_started()}</Table.Head>
						<Table.Head>{m.terminal_resume_status()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.terminal_resume_id()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.terminal_resume_cwd()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.terminal_resume_action()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each data.sessions as s (s.id)}
						{@const state = sessionState(s)}
						<Table.Row data-session-id={s.id} data-current={state.tone === 'ok'}>
							<Table.Cell>{formatDateTime(s.startedAt)}</Table.Cell>
							<Table.Cell><StatusBadge tone={state.tone} text={state.text} /></Table.Cell>
							<Table.Cell class="hidden font-mono text-xs sm:table-cell">{s.id}</Table.Cell>
							<Table.Cell class="hidden font-mono text-xs sm:table-cell">{s.cwd}</Table.Cell>
							<Table.Cell>
								<div class="flex flex-wrap items-center justify-end gap-2">
									{#if state.tone !== 'ok'}
										<Button variant="secondary" class="tap" onclick={() => start(s.id)}>
											{m.terminal_resume_action()}
										</Button>
									{/if}
									<ConfirmButton
										label={m.terminal_resume_close()}
										title={m.terminal_resume_close_title({ id: s.id })}
										description={m.terminal_close_desc()}
										confirmLabel={m.terminal_close_confirm()}
										onconfirm={() => closeListed(s.id)}
									>
										{#snippet icon()}<XIcon />{/snippet}
									</ConfirmButton>
								</div>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</Card.Content>
	</Card.Root>
{:else if client.status === 'idle'}
	<EmptyState
		icon={TerminalIcon}
		title={m.terminal_empty_title()}
		description={m.terminal_empty_desc()}
	/>
{/if}
