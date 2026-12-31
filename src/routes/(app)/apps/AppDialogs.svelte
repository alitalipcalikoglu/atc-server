<script lang="ts">
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import type { QuotaStatus } from '#lib/server/host/disk-quota.js';
	import { goto } from '$app/navigation';
	import { toast } from '#lib/toast.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import { act } from '#lib/action-url.js';
	import { emptyAppValues, type ActiveApp, type AppValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import type { PhpVersionView } from '#lib/server/apps/php-runtimes.js';
	import AppFields from './AppFields.svelte';
	import { href } from '#lib/href.js';
	import { dialogsOf } from '#lib/dialogs.js';

	let {
		active = $bindable(null),
		runtimes,
		php,
		accounts,
		databases = [],
		onjob,
		quota = null
	}: {
		quota?: QuotaStatus | null;
		active: ActiveApp;
		runtimes: readonly string[];
		php: readonly PhpVersionView[];
		accounts: readonly AccountOption[];
		/** Databases a new WordPress can use. */
		databases?: readonly { id: string; name: string }[];
		/** A new app that is still being set up: its job is followed. */
		onjob?: (jobId: string, appId: string) => void;
	} = $props();

	let values = $state<AppValues>(emptyAppValues());

	// every opening starts from empty values
	whenOpened(
		() => active?.kind === 'create',
		() => {
			values = emptyAppValues();
			// with an account on file the repository picker is the first choice
			if (accounts.length) {
				values.sourceKind = 'account';
				values.accountId = accounts[0].id;
			}
		}
	);

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	const target = $derived(active && active.kind !== 'create' ? active.app : null);
	const name = $derived(target?.name ?? '');
</script>

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.apps_create_title()}
		size="md"
		description={m.apps_create_desc()}
		action={act('create')}
		submitLabel={m.apps_create_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			if (typeof data.jobId === 'string') return onjob?.(data.jobId, String(data.id));
			toast.success(m.apps_create_done({ name: values.name }));
			void goto(href(`/apps/${String(data.id)}?tab=deploy`));
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<AppFields
				bind:values
				{runtimes}
				{php}
				{accounts}
				{databases}
				{errors}
				{quota}
				idPrefix="apps-create"
				mode="create"
			/>
		{/snippet}
	</FormDialog>
{:else if target && (active?.kind === 'restart' || active?.kind === 'reload' || active?.kind === 'start')}
	{@const kind = active.kind}
	<FormDialog
		bind:open={dialogs[kind].open}
		title={kind === 'restart'
			? m.apps_restart_title({ name })
			: kind === 'reload'
				? m.apps_reload_title({ name })
				: m.apps_start_title({ name })}
		description={kind === 'restart'
			? m.apps_restart_desc()
			: kind === 'reload'
				? m.apps_reload_desc()
				: m.apps_start_desc()}
		action={act('process')}
		fields={{ id: target.id, action: kind }}
		submitLabel={kind === 'restart'
			? m.apps_restart_submit()
			: kind === 'reload'
				? m.apps_reload_submit()
				: m.apps_start_submit()}
		onsuccess={() =>
			toast.success(
				kind === 'restart'
					? m.apps_restart_done({ name })
					: kind === 'reload'
						? m.apps_reload_done({ name })
						: m.apps_start_done({ name })
			)}
	/>
{:else if target && active?.kind === 'stop'}
	<FormDialog
		bind:open={dialogs.stop.open}
		danger
		title={m.apps_stop_title({ name })}
		description={m.apps_stop_desc()}
		action={act('process')}
		fields={{ id: target.id, action: 'stop' }}
		submitLabel={m.apps_stop_submit()}
		onsuccess={() => toast.success(m.apps_stop_done({ name }))}
	/>
{:else if target && active?.kind === 'delete'}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.apps_delete_title({ name })}
		description={m.apps_delete_desc({ user: target.user, dir: target.dir })}
		action={act('delete')}
		fields={{ id: target.id }}
		submitLabel={m.apps_delete_submit()}
		onsuccess={() => toast.success(m.apps_delete_done({ name }))}
	/>
{/if}
