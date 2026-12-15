<script lang="ts">
	// "Add GitHub account": paste a personal access token, or run the OAuth device flow with the
	// user's own OAuth app (the panel shows the code, GitHub authorises, the server polls for the token).
	import { onDestroy } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import type { DeviceState } from '#lib/git-accounts.js';
	import * as m from '#lib/paraglide/messages.js';

	let { open = $bindable(false) }: { open: boolean } = $props();

	type Mode = 'pat' | 'device';
	let mode = $state<Mode>('pat');
	let token = $state('');
	let clientId = $state('');
	type Session = { id: string; userCode: string; verificationUri: string };
	let session = $state<Session | null>(null);
	let device = $state<DeviceState | null>(null);
	let pollError = $state<string | null>(null);
	let timer: ReturnType<typeof setTimeout> | null = null;

	const modes = [
		{ value: 'pat' as const, label: m.git_accounts_mode_pat() },
		{ value: 'device' as const, label: m.git_accounts_mode_device() }
	];
	const act = (name: string): string => actionUrl(page.url.search, name);

	function stopPolling(): void {
		if (timer) clearTimeout(timer);
		timer = null;
	}
	function reset(): void {
		stopPolling();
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
			const res = await fetch(`/api/git/device/${id}`);
			if (!res.ok) throw new Error(String(res.status));
			const state = (await res.json()) as DeviceState;
			device = state;
			if (state.status === 'pending') {
				timer = setTimeout(() => void poll(id), 2000);
				return;
			}
			if (state.status === 'done') {
				await invalidateAll();
				toast.success(m.git_accounts_device_done({ login: state.accountId ?? '' }));
				open = false;
			}
		} catch (e) {
			pollError = e instanceof Error ? e.message : String(e);
		}
	}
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
		<div>
			<SegmentedControl
				value={mode}
				options={modes}
				label={m.git_accounts_add_title()}
				onchange={(v: Mode) => {
					mode = v;
					reset();
				}}
			/>
		</div>
		{#if mode === 'pat'}
			<TextField
				id="git-account-token"
				name="token"
				type="password"
				autocomplete="off"
				label={m.git_accounts_field_token()}
				help={m.git_accounts_token_help()}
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
				<p class="text-sm text-muted-foreground">{m.git_accounts_device_code()}</p>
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
