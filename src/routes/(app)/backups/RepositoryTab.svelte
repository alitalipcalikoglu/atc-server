<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import type { ActiveBackup } from '#lib/backups.js';
	import { repoKindLabels } from '#lib/backup-labels.js';
	import type { BackupData } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import ToastForm from './ToastForm.svelte';
	import PlugIcon from '@lucide/svelte/icons/plug';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let { data, active = $bindable(null) }: { data: BackupData; active: ActiveBackup } = $props();

	const act = (name: string): string => actionUrl(page.url.search, name);
	const toOverview = $derived(href('/backups'));
</script>

{#if !data.installed}
	<WarnAlert title={m.backup_repo_needs_restic()} testid="repo-needs-restic">
		<a class="underline underline-offset-4" href={toOverview}>
			{m.backup_repo_needs_restic_link()}
		</a>
	</WarnAlert>
{/if}

<SectionCard title={m.backup_repo_title()} description={m.backup_repo_desc()} layout="stack">
	{#snippet tools()}
		{#if data.installed && data.repo === null}
			<HeaderIconButton
				label={m.backup_connect()}
				icon={PlugIcon}
				onclick={() => (active = { kind: 'connect' })}
			/>
		{/if}
	{/snippet}

	{#if !data.repo}
		<EmptyState
			icon={HardDriveIcon}
			title={m.backup_repo_empty_title()}
			description={m.backup_repo_empty_desc()}
		/>
	{:else}
		<div data-testid="repo-card">
			<KeyValue
				items={[
					{ label: m.backup_repo_kind(), value: repoKindLabels[data.repo.kind]() },
					{ label: m.backup_repo_target(), value: data.repo.target, mono: true },
					{
						label: m.backup_repo_password(),
						value: data.repo.passwordless ? m.backup_secret_none() : m.backup_secret_set()
					},
					...(data.repo.kind === 'local'
						? []
						: [{ label: m.backup_repo_credentials(), value: m.backup_secret_set() }])
				]}
			/>
		</div>
		<p class="text-sm text-muted-foreground">{m.backup_repo_change_help()}</p>
		<div class="flex flex-wrap items-center gap-2">
			<ToastForm
				action={act('test')}
				onsuccess={(r: Record<string, unknown>) =>
					toast.success(r.existed ? m.backup_repo_test_ok() : m.backup_repo_test_created())}
			>
				{#snippet children({ busy }: { busy: boolean })}
					<LoadingButton type="submit" variant="secondary" loading={busy} class="tap">
						{m.backup_repo_test()}
					</LoadingButton>
				{/snippet}
			</ToastForm>
			<Button
				variant="outline"
				class="tap border-destructive/50 text-destructive hover:text-destructive"
				onclick={() => (active = { kind: 'remove' })}
			>
				{m.backup_repo_remove()}
			</Button>
		</div>
	{/if}
</SectionCard>
