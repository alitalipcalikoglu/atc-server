<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { REFRESH } from '#lib/refresh.js';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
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
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TerminalPane from '#lib/components/app/TerminalPane.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { actionUrl } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { postAction } from '#lib/post-action.js';
	import * as m from '#lib/paraglide/messages.js';
	import {
		TerminalClient,
		type TerminalPaneApi,
		type TerminalStatus
	} from '#lib/terminal-client.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let pane: TerminalPaneApi | null = null;
	const client = new TerminalClient((bytes) => pane?.write(bytes));
	// the account a *new* shell runs as; resumed shells keep their own
	let user = $state('root');
	// `?cwd=/path` (the file manager's "terminal here" button) opens a fresh shell in that directory
	const cwd = $derived(page.url.searchParams.get('cwd') || undefined);
	const userOptions = $derived(data.users.map((u) => ({ value: u, label: u })));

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

	function start(resume?: string): void {
		if (!pane) return;
		pane.reset();
		// the select follows the shell on screen, so a resumed shell shows the account it runs as
		const resumedUser = resume ? data.sessions.find((s) => s.id === resume)?.user : undefined;
		if (resumedUser && data.users.includes(resumedUser)) user = resumedUser;
		client.connect(pane.size(), resume, {
			user: resume ? undefined : user,
			cwd: resume ? undefined : cwd
		});
		pane.focus();
	}

	function closeSession(): void {
		client.close();
		void invalidate(REFRESH.terminal);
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
			const timers = [300, 1500].map((ms) =>
				setTimeout(() => void invalidate(REFRESH.terminal), ms)
			);
			return () => timers.forEach(clearTimeout);
		}
		// a shell that exited (or was closed) leaves the list
		if (client.status === 'exit' || client.status === 'closed') void invalidate(REFRESH.terminal);
	});
</script>

<PageTitle section={m.nav_terminal()} />

<PageHeader title={m.nav_terminal()}>
	{#snippet meta()}{cwd ? m.terminal_cwd_desc({ path: cwd }) : m.terminal_desc()}{/snippet}
	{#snippet badges()}
		<StatusBadge tone={statusTone[client.status]} text={statusText} />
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

<div class="flex min-w-0 flex-col gap-1.5">
	<div class="flex min-w-0 flex-wrap items-end gap-3">
		<div class="w-full max-w-xs">
			<SelectField
				id="terminal-user"
				name="user"
				label={m.terminal_user_label()}
				options={userOptions}
				bind:value={user}
			/>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<Button variant={active ? 'secondary' : 'default'} class="tap" onclick={() => start()}>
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
		</div>
	</div>
	<p class="text-sm text-muted-foreground">{m.terminal_user_help()}</p>
</div>

<!-- The newest shell left open earlier comes back; "Yeni oturum" opens a fresh one. -->
<TerminalPane
	{client}
	onready={(api: TerminalPaneApi) => {
		pane = api;
		start(cwd ? undefined : data.sessions[0]?.id);
	}}
/>

{#if data.sessions.length}
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.terminal_resume_title()}</h2></Card.Title>
			<Card.Description>{m.terminal_resume_desc()}</Card.Description>
			{#if waiting > 0}
				<Card.Action>
					<ConfirmButton
						iconComponent={XIcon}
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
						<Table.Head class="hidden sm:table-cell">{m.terminal_resume_user()}</Table.Head>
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
							<Table.Cell class="hidden font-mono text-xs sm:table-cell">{s.user}</Table.Cell>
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
