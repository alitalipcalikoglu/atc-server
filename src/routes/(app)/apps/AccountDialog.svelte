<script lang="ts">
	// "Add account" (GitHub, GitLab, Gitea/Forgejo): paste a personal access token, or run the OAuth device flow with the
	// user's own OAuth app (the panel shows the code, GitHub authorises, the server polls for the token).
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { errMessage } from '#lib/shared/error-message.js';
	import { Latest } from '#lib/latest.js';
	import { laterVisible } from '#lib/visible.js';
	import { onDestroy } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { toast } from '#lib/toast.js';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import {
		GIT_PROVIDERS,
		GITLAB_URL,
		PROVIDER_NAMES,
		type DeviceState,
		type GitProvider
	} from '#lib/git-accounts.js';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { open = $bindable(false) }: { open: boolean } = $props();

	type Mode = 'pat' | 'device';
	let provider = $state<GitProvider>('github');
	let baseUrl = $state('');
	let picked = $state<Mode>('pat');
	// only GitHub has the device flow
	const mode = $derived(provider === 'github' ? picked : 'pat');
	const providers = GIT_PROVIDERS.map((value) => ({ value, label: PROVIDER_NAMES[value] }));
	const tokenHelp = {
		github: m.git_accounts_token_help,
		gitlab: m.git_accounts_token_help_gitlab,
		gitea: m.git_accounts_token_help_gitea
	};
	function pickProvider(v: string): void {
		provider = v as GitProvider;
		baseUrl = provider === 'gitlab' ? GITLAB_URL : '';
		reset();
	}
	let token = $state('');
	let clientId = $state('');
	type Session = { id: string; userCode: string; verificationUri: string };
	let session = $state<Session | null>(null);
	let device = $state<DeviceState | null>(null);
	let pollError = $state<string | null>(null);
	let cancelPoll: (() => void) | null = null;

	const modes = [
		{ value: 'pat' as const, label: m.git_accounts_mode_pat() },
		{ value: 'device' as const, label: m.git_accounts_mode_device() }
	];

	// One attempt's questions. A question on its way when the window closed went on: its answer
	// was taken and the next one planned, for an attempt nobody watched (audit 2026-12-23).
	const asking = new Latest();
	function stopPolling(): void {
		asking.cancel();
		cancelPoll?.();
		cancelPoll = null;
	}
	function reset(): void {
		stopPolling();
		// the server asks GitHub until the code runs out: an attempt that was given up is told so
		if (session && device?.status !== 'done')
			void fetch(`/api/git/device/${session.id}`, { method: 'DELETE', keepalive: true }).catch(
				() => undefined
			);
		token = '';
		session = null;
		device = null;
		pollError = null;
	}
	onDestroy(stopPolling);

	// closing the dialog forgets the attempt; the next opening starts clean
	$effect(() => {
		if (!open) reset();
	});

	async function poll(id: string): Promise<void> {
		try {
			const got = await asking.run((signal) =>
				getJson<Replies['git/device']>(`/api/git/device/${id}`, { signal, quiet: true })
			);
			// the attempt was given up meanwhile
			if (!got) return;
			const state = got.value;
			device = state;
			if (state.status === 'pending') {
				cancelPoll = laterVisible(() => void poll(id), 2000);
				return;
			}
			if (state.status === 'done') {
				await invalidateAll();
				toast.success(m.git_accounts_device_done({ login: state.accountId ?? '' }));
				open = false;
			}
		} catch (e) {
			pollError = errMessage(e);
		}
	}
	/** An address shape, not text: the same in every language. */
	const EXAMPLE_URL = 'https://git.example.com';
</script>

<FormDialog
	bind:open
	title={m.git_accounts_add_title()}
	description={m.git_accounts_add_desc()}
	action={mode === 'pat' ? act('addAccount') : act('deviceStart')}
	submitLabel={mode === 'pat' ? m.git_accounts_add_submit() : m.git_accounts_device_submit()}
	keepOpen={mode === 'device'}
	disabled={mode === 'device' && session !== null}
	onsuccess={(data: Record<string, unknown>) => {
		if (mode === 'pat') {
			const login = (data.account as { login?: string } | undefined)?.login ?? '';
			toast.success(m.git_accounts_add_done({ login }));
			return;
		}
		const s = data.session as Session | undefined;
		if (s) {
			session = s;
			device = { status: 'pending', accountId: null, error: null, expiresAt: '' };
			void poll(s.id);
		}
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<SelectField
			id="git-account-provider"
			name={mode === 'pat' ? 'provider' : undefined}
			label={m.git_accounts_field_provider()}
			options={providers}
			bind:value={() => provider, pickProvider}
		/>
		{#if provider === 'github'}
			<div>
				<SegmentedControl
					value={mode}
					options={modes}
					label={m.git_accounts_add_title()}
					onchange={(v: Mode) => {
						picked = v;
						reset();
					}}
				/>
			</div>
		{:else}
			<TextField
				id="git-account-base-url"
				name="baseUrl"
				label={m.git_accounts_field_base_url()}
				help={m.git_accounts_base_url_help()}
				placeholder={EXAMPLE_URL}
				error={errors.baseUrl}
				bind:value={baseUrl}
				required
			/>
		{/if}
		{#if mode === 'pat'}
			<TextField
				id="git-account-token"
				name="token"
				type="password"
				autocomplete="off"
				label={m.git_accounts_field_token()}
				help={tokenHelp[provider]()}
				error={errors.token}
				bind:value={token}
				required
			/>
		{:else if !session}
			<TextField
				id="git-account-client-id"
				name="clientId"
				autocomplete="off"
				label={m.git_accounts_field_client_id()}
				help={m.git_accounts_client_id_help()}
				error={errors.clientId}
				bind:value={clientId}
				required
			/>
		{:else}
			<input type="hidden" name="clientId" value={clientId} />
			<div class="flex flex-col gap-3 rounded-md border p-4" data-testid="device-flow">
				<Muted>{m.git_accounts_device_code()}</Muted>
				<p class="font-mono text-2xl font-semibold tracking-widest select-all">
					{session.userCode}
				</p>
				<div class="flex flex-wrap items-center gap-3">
					<Button
						href={session.verificationUri}
						target="_blank"
						rel="noopener"
						variant="secondary"
						class="tap"
					>
						<ExternalLinkIcon />{m.git_accounts_device_open()}
					</Button>
					{#if device?.status === 'pending'}
						<StatusBadge tone="info" text={m.git_accounts_device_waiting()} />
					{:else if device?.status === 'expired'}
						<StatusBadge tone="warn" text={m.git_accounts_device_expired()} />
					{:else if device?.status === 'failed'}
						<StatusBadge
							tone="err"
							text={m.git_accounts_device_failed({ error: device.error ?? '' })}
						/>
					{/if}
				</div>
				<FormError message={pollError ?? undefined} />
			</div>
		{/if}
	{/snippet}
</FormDialog>
