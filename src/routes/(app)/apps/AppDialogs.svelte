<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { emptyAppValues, type ActiveApp, type AppValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import AppFields from './AppFields.svelte';

	let {
		active = $bindable(null),
		runtimes,
		accounts
	}: {
		active: ActiveApp;
		runtimes: readonly string[];
		accounts: readonly { id: string; login: string }[];
	} = $props();

	let values = $state<AppValues>(emptyAppValues());

	// every opening starts from empty values
	$effect(() => {
		if (active?.kind !== 'create') return;
		untrack(() => {
			values = emptyAppValues();
			// with an account on file the repository picker is the first choice
			if (accounts.length) {
				values.sourceKind = 'github';
				values.accountId = accounts[0].id;
			}
		});
	});

	type Kind = 'create' | 'restart' | 'reload' | 'stop' | 'start' | 'delete';
	const shown = (kind: Kind) => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		create: shown('create'),
		restart: shown('restart'),
		reload: shown('reload'),
		stop: shown('stop'),
		start: shown('start'),
		delete: shown('delete')
	};
	const act = (name: string): string => actionUrl(page.url.search, name);
	const target = $derived(active && active.kind !== 'create' ? active.app : null);
	const name = $derived(target?.name ?? '');
</script>

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.apps_create_title()}
		description={m.apps_create_desc()}
		action={act('create')}
		submitLabel={m.apps_create_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			if (typeof data.keyError === 'string')
				toast.warning(m.apps_create_key_failed({ name: values.name, error: data.keyError }));
			else toast.success(m.apps_create_done({ name: values.name }));
			void goto(resolve(localizeHref(`/apps/${String(data.id)}?tab=deploy`) as ResolvablePath));
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<AppFields bind:values {runtimes} {accounts} {errors} idPrefix="apps-create" mode="create" />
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
