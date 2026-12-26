<script lang="ts">
	// "Automatic deploy" on the deploy tab of an app and of a static site: a git push to the
	// deployed branch starts a deploy through a signed webhook (src/lib/server/apps/deploy-hooks.ts).
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { act } from '#lib/action-url.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { formatDateTime } from '#lib/format.js';
	import { shortCommit } from '#lib/sites.js';
	import type { HookView } from '#lib/server/apps/deploy-hook-actions.js';
	import * as m from '#lib/paraglide/messages.js';

	let { hook, branch }: { hook: HookView; branch: string | null } = $props();

	type Shown = { url: string; secret: string; onGitHub: boolean };
	let confirm = $state<'enable' | 'disable' | 'rotate' | null>(null);
	let shown = $state<Shown | null>(null);

	const github = new FormSubmit({ onok: () => toast.success(m.autodeploy_github_done()) });

	const results: Record<NonNullable<HookView['lastResult']>, [Tone, () => string]> = {
		started: ['ok', m.autodeploy_result_started],
		queued: ['info', m.autodeploy_result_queued],
		skipped: ['muted', m.autodeploy_result_skipped],
		ignored: ['muted', m.autodeploy_result_ignored],
		refused: ['err', m.autodeploy_result_refused]
	};
	const last = $derived(hook.lastResult ? results[hook.lastResult] : null);

	function reveal(data: Record<string, unknown>): void {
		shown = {
			url: String(data.url),
			secret: String(data.secret),
			onGitHub: data.onGitHub === true
		};
	}
</script>

<SectionCard title={m.autodeploy_title()} description={m.autodeploy_desc()} layout="stack">
	<div data-testid="autodeploy">
		<SwitchRow
			label={m.autodeploy_switch()}
			description={branch ? m.autodeploy_switch_desc({ branch }) : m.autodeploy_no_git()}
			checked={hook.enabled}
			disabled={!branch && !hook.enabled}
			onchange={(on) => (confirm = on ? 'enable' : 'disable')}
		/>
	</div>
	{#if hook.enabled}
		<CommandBlock command={hook.url} label={m.autodeploy_url()} />
		<SettingRow label={m.autodeploy_last()}>
			{#snippet badge()}
				{#if hook.onGitHub}<StatusBadge tone="info" text={m.autodeploy_github_on()} />{/if}
			{/snippet}
			{#snippet control()}
				<div class="flex flex-wrap items-center justify-end gap-2" data-testid="autodeploy-last">
					{#if last && hook.lastAt}
						<StatusBadge tone={last[0]} text={last[1]()} />
						<Muted as="span">
							{hook.lastCommit
								? m.autodeploy_last_at({
										time: formatDateTime(hook.lastAt),
										commit: shortCommit(hook.lastCommit)
									})
								: formatDateTime(hook.lastAt)}
						</Muted>
					{:else}
						<Muted as="span">{m.autodeploy_last_never()}</Muted>
					{/if}
				</div>
			{/snippet}
		</SettingRow>
		<FormError message={github.error ?? undefined} />
		<div class="flex flex-wrap items-center gap-2">
			{#if hook.canGitHub}
				<form method="POST" action={act('hookGitHub')} use:enhance={github.enhance}>
					<LoadingButton type="submit" variant="secondary" class="tap" loading={github.busy}>
						{hook.onGitHub ? m.autodeploy_github_reinstall() : m.autodeploy_github_install()}
					</LoadingButton>
				</form>
			{/if}
			<Button type="button" variant="secondary" class="tap" onclick={() => (confirm = 'rotate')}>
				{m.autodeploy_rotate()}
			</Button>
		</div>
		{#if !hook.onGitHub}
			<div class="flex min-w-0 flex-col gap-1 text-sm">
				<span class="font-medium">{m.autodeploy_howto_title()}</span>
				<Muted>{m.autodeploy_howto_github()}</Muted>
				<Muted>{m.autodeploy_howto_gitlab()}</Muted>
				<Muted>{m.autodeploy_howto_gitea()}</Muted>
				<Muted>{m.autodeploy_howto_reach()}</Muted>
			</div>
		{/if}
	{/if}
</SectionCard>

<FormDialog
	bind:open={() => confirm === 'enable', (open) => !open && (confirm = null)}
	title={m.autodeploy_enable_title()}
	description={m.autodeploy_enable_desc()}
	action={act('hookEnable')}
	submitLabel={m.autodeploy_enable_submit()}
	onsuccess={(data: Record<string, unknown>) => {
		confirm = null;
		toast.success(m.autodeploy_enabled_done());
		reveal(data);
	}}
/>
<FormDialog
	bind:open={() => confirm === 'disable', (open) => !open && (confirm = null)}
	title={m.autodeploy_disable_title()}
	description={m.autodeploy_disable_desc()}
	action={act('hookDisable')}
	submitLabel={m.autodeploy_disable_submit()}
	danger
	onsuccess={() => {
		confirm = null;
		toast.success(m.autodeploy_disabled_done());
	}}
/>
<FormDialog
	bind:open={() => confirm === 'rotate', (open) => !open && (confirm = null)}
	title={m.autodeploy_rotate_title()}
	description={m.autodeploy_rotate_desc()}
	action={act('hookRotate')}
	submitLabel={m.autodeploy_rotate_submit()}
	danger
	onsuccess={(data: Record<string, unknown>) => {
		confirm = null;
		reveal(data);
	}}
/>

<ViewDialog
	bind:open={() => shown !== null, (open) => !open && (shown = null)}
	title={m.autodeploy_secret_title()}
	testid="autodeploy-secret"
>
	{#if shown}
		<div class="flex min-w-0 flex-col gap-4">
			{#if shown.onGitHub}
				<Notice tone="info">{m.autodeploy_secret_github()}</Notice>
			{:else}
				<Notice tone="warn">{m.autodeploy_secret_desc()}</Notice>
			{/if}
			<CommandBlock command={shown.url} label={m.autodeploy_url()} />
			<CommandBlock command={shown.secret} label={m.autodeploy_secret()} />
		</div>
	{/if}
</ViewDialog>
