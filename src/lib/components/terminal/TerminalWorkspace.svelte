<script lang="ts">
	// Everything of the terminal: the shell, the account it runs as and the shells left open.
	import type { TerminalList } from '#lib/terminal-list.js';
	import type { TerminalSession } from '#lib/server/host/terminal.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import TerminalIcon from '@lucide/svelte/icons/square-terminal';
	import PowerOffIcon from '@lucide/svelte/icons/power-off';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TerminalPanel from '#lib/components/app/TerminalPanel.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { TerminalClient } from '#lib/terminal-client.svelte.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { terminalList } from '#lib/tool-windows.svelte.js';
	import { routeAction } from '#lib/action-url.js';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let {
		client,
		first,
		as,
		cwd
	}: {
		/** Owned by the window, which shows its state in the title. */
		client: TerminalClient;
		first: TerminalList;
		/** The account to start with; that of the resumed shell, or root, when left out. */
		as?: string;
		/** A new shell in this folder instead of the one left open. */
		cwd?: string;
	} = $props();

	let fetched = $state.raw<TerminalList | null>(null);
	const data = $derived(fetched ?? first);
	async function refresh(): Promise<void> {
		// a failed refresh keeps the list that is there
		fetched = await terminalList().catch(() => fetched);
	}

	// svelte-ignore state_referenced_locally
	// the newest shell of this account nobody is at: one open in another tab or window stays there
	const newest = cwd ? undefined : first.sessions.find((s) => !s.attached && s.by === first.me);
	// the account a *new* shell runs as; resumed shells keep their own
	// svelte-ignore state_referenced_locally
	let user = $state(as ?? (newest && first.users.includes(newest.user) ? newest.user : 'root'));
	const users = $derived(data.users.includes(user) ? data.users : [...data.users, user]);
	/** Continues a listed shell; the select follows it and shows the account it runs as. */
	function resume(s: Session): void {
		if (data.users.includes(s.user)) user = s.user;
		client.start({}, s.id, false, s.by !== data.me);
	}

	const verbs = new RowActions();
	/** Closes every waiting (detached) shell; the one attached here and those open elsewhere stay. */
	const closeOthers = () =>
		verbs
			.run(
				routeAction('/terminal', 'closeAll'),
				{ keep: client.active ? (client.sessionId ?? '') : '' },
				(data) => m.terminal_closed_all({ count: Number(data.count ?? 0) })
			)
			.then(refresh);

	const waiting = $derived(
		data.sessions.filter(
			(s) => !s.attached && s.by === data.me && !(client.active && s.id === client.sessionId)
		).length
	);
	const sessionState = (s: (typeof data.sessions)[number]): { tone: Tone; text: string } =>
		client.active && s.id === client.sessionId
			? { tone: 'ok', text: m.terminal_session_here() }
			: s.attached
				? { tone: 'info', text: m.terminal_session_elsewhere() }
				: { tone: 'muted', text: m.terminal_session_detached() };

	/** Closes a listed shell without attaching to it first. */
	const closeListed = (id: string) =>
		verbs
			.run(routeAction('/terminal', 'close'), { id }, () => m.terminal_resume_closed())
			.then(refresh);

	// Once a connection settles the list has changed: the new shell is attached and the previous
	// one detaches when its socket closes, which lands a little later, so refresh twice.
	$effect(() => {
		if (client.status === 'open') {
			const timers = [300, 1500].map((ms) => setTimeout(() => void refresh(), ms));
			return () => timers.forEach(clearTimeout);
		}
		// a shell that exited (or was closed) leaves the list
		if (client.status === 'exit' || client.status === 'closed' || client.status === 'moved')
			void refresh();
	});

	type Session = TerminalSession;
</script>

{#snippet resumeStatusCell(s: Session)}
	{@const state = sessionState(s)}
	<StatusBadge tone={state.tone} text={state.text} />
{/snippet}

<!-- The newest shell left open earlier comes back; "Yeni oturum" opens a fresh one. -->
<TerminalPanel
	{client}
	{users}
	bind:user
	{cwd}
	resume={newest?.id}
	onclosed={() => void refresh()}
/>

{#snippet sessionTools()}
	<RefreshButton onrefresh={refresh} />
	{#if waiting > 0}
		<ConfirmButton
			iconComponent={PowerOffIcon}
			label={m.terminal_close_all()}
			title={m.terminal_close_all_title()}
			description={m.terminal_close_all_desc({ count: waiting })}
			confirmLabel={m.terminal_close_confirm()}
			onconfirm={closeOthers}
		/>
	{/if}
{/snippet}
<!-- The list keeps one height however many shells are open: rows scroll inside it, so the window
     never grows or jumps as shells open and close. -->
<SectionCard
	title={m.terminal_resume_title()}
	description={m.terminal_resume_desc()}
	tools={sessionTools}
>
	<div class="h-56 min-h-0 overflow-y-auto overscroll-contain" data-testid="terminal-sessions">
		{#if data.sessions.length}
			<RecordTable
				label={m.terminal_resume_title()}
				items={data.sessions}
				rowKey={(s: Session) => s.id}
				row={(s: Session) => ({
					'data-session-id': s.id,
					'data-current': sessionState(s).tone === 'ok'
				})}
				columns={[
					{ label: m.terminal_resume_started(), text: (s: Session) => formatDateTime(s.startedAt) },
					{ label: m.terminal_resume_status(), cell: resumeStatusCell },
					{
						label: m.terminal_resume_user(),
						hideBelow: 'sm',
						mono: true,
						text: (s: Session) => s.user
					},
					{
						label: m.terminal_resume_by(),
						hideBelow: 'sm',
						text: (s: Session) => s.by ?? m.terminal_by_unknown()
					},
					{
						label: m.terminal_resume_id(),
						hideBelow: 'sm',
						mono: true,
						text: (s: Session) => s.id
					},
					{
						label: m.terminal_resume_cwd(),
						hideBelow: 'sm',
						mono: true,
						text: (s: Session) => s.cwd
					}
				]}
			>
				{#snippet actions(s: Session)}
					{@const state = sessionState(s)}
					{#if state.tone !== 'ok' && s.by !== data.me}
						<ConfirmButton
							tone="default"
							label={m.terminal_take()}
							title={m.terminal_take_title({ name: s.by ?? m.terminal_by_unknown() })}
							description={m.terminal_take_desc()}
							confirmLabel={m.terminal_take_confirm()}
							onconfirm={() => resume(s)}
						/>
					{:else if state.tone !== 'ok'}
						<Button variant="secondary" class="tap" onclick={() => resume(s)}>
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
						{#snippet icon()}<PowerOffIcon />{/snippet}
					</ConfirmButton>
				{/snippet}
			</RecordTable>
		{:else}
			<EmptyState
				icon={TerminalIcon}
				title={m.terminal_empty_title()}
				description={m.terminal_empty_desc()}
			/>
		{/if}
	</div>
</SectionCard>
