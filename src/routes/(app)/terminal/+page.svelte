<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { invalidate } from '$app/navigation';
	import { REFRESH } from '#lib/refresh.js';
	import { page } from '$app/state';
	import TerminalIcon from '@lucide/svelte/icons/square-terminal';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TerminalPanel from '#lib/components/app/TerminalPanel.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { TerminalClient } from '#lib/terminal-client.svelte.js';
	import type { PageProps } from './$types';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import TerminalStatusBadge from '#lib/components/app/TerminalStatusBadge.svelte';

	let { data }: PageProps = $props();

	const client = new TerminalClient();
	// the account a *new* shell runs as; resumed shells keep their own
	// svelte-ignore state_referenced_locally
	const newest = page.url.searchParams.has('cwd') ? undefined : data.sessions[0];
	// svelte-ignore state_referenced_locally
	let user = $state(newest && data.users.includes(newest.user) ? newest.user : 'root');
	// `?cwd=/path` (the file manager's "terminal here" button) opens a fresh shell in that directory
	const cwd = $derived(page.url.searchParams.get('cwd') || undefined);
	/** Continues a listed shell; the select follows it and shows the account it runs as. */
	function resume(s: Session): void {
		if (data.users.includes(s.user)) user = s.user;
		client.start({}, s.id);
	}

	const verbs = new RowActions();
	/** Closes every waiting (detached) shell; the one attached here and those open elsewhere stay. */
	const closeOthers = () =>
		verbs.run('closeAll', { keep: client.active ? (client.sessionId ?? '') : '' }, (data) =>
			m.terminal_closed_all({ count: Number(data.count ?? 0) })
		);

	const waiting = $derived(
		data.sessions.filter((s) => !s.attached && !(client.active && s.id === client.sessionId)).length
	);
	const sessionState = (s: (typeof data.sessions)[number]): { tone: Tone; text: string } =>
		client.active && s.id === client.sessionId
			? { tone: 'ok', text: m.terminal_session_here() }
			: s.attached
				? { tone: 'info', text: m.terminal_session_elsewhere() }
				: { tone: 'muted', text: m.terminal_session_detached() };

	/** Closes a listed shell without attaching to it first. */
	const closeListed = (id: string) => verbs.run('close', { id }, () => m.terminal_resume_closed());

	// Once a connection settles the list has changed: the new shell is attached and the previous
	// one detaches when its socket closes, which lands a little later, so refresh twice.
	$effect(() => {
		if (client.status === 'open') {
			const timers = [300, 1500].map((ms) =>
				setTimeout(() => void invalidate(REFRESH.terminal), ms)
			);
			return () => timers.forEach(clearTimeout);
		}
		// a shell that exited (or was closed) leaves the list
		if (client.status === 'exit' || client.status === 'closed') void invalidate(REFRESH.terminal);
	});

	type Session = PageProps['data']['sessions'][number];
</script>

{#snippet resumeStatusCell(s: Session)}
	{@const state = sessionState(s)}
	<StatusBadge tone={state.tone} text={state.text} />
{/snippet}

<PageTitle section={m.nav_terminal()} />

<PageHeader title={m.nav_terminal()}>
	{#snippet meta()}{cwd ? m.terminal_cwd_desc({ path: cwd }) : m.terminal_desc()}{/snippet}
	{#snippet badges()}
		<TerminalStatusBadge {client} />
	{/snippet}
</PageHeader>

<!-- The newest shell left open earlier comes back; "Yeni oturum" opens a fresh one. -->
<TerminalPanel
	{client}
	users={data.users}
	bind:user
	{cwd}
	resume={newest?.id}
	onclosed={() => void invalidate(REFRESH.terminal)}
/>

{#if data.sessions.length}
	{#snippet sessionTools()}
		<RefreshButton scope="terminal" />
		{#if waiting > 0}
			<ConfirmButton
				iconComponent={XIcon}
				label={m.terminal_close_all()}
				title={m.terminal_close_all_title()}
				description={m.terminal_close_all_desc({ count: waiting })}
				confirmLabel={m.terminal_close_confirm()}
				onconfirm={closeOthers}
			/>
		{/if}
	{/snippet}
	<SectionCard
		title={m.terminal_resume_title()}
		description={m.terminal_resume_desc()}
		tools={sessionTools}
	>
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
				{#if state.tone !== 'ok'}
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
					{#snippet icon()}<XIcon />{/snippet}
				</ConfirmButton>
			{/snippet}
		</RecordTable>
	</SectionCard>
{:else if client.status === 'idle'}
	<EmptyState
		icon={TerminalIcon}
		title={m.terminal_empty_title()}
		description={m.terminal_empty_desc()}
	/>
{/if}
