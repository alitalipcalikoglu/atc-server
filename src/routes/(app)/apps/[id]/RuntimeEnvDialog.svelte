<script lang="ts">
	// What the running app actually sees: the environment each of its processes was started with,
	// read from the system, not the panel's settings (a change there shows here after a restart).
	import { untrack } from 'svelte';
	import EnvTable from '#lib/components/app/EnvTable.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { isPm2Variable } from '#lib/apps.js';
	import { splitEnv } from '#lib/docker.js';
	import { track } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	type Runtime = { process: string; entry: string | null; pid: number; env: string[] };

	let {
		open = $bindable(false),
		appId,
		appName
	}: { open?: boolean; appId: string; appName: string } = $props();

	let processes = $state<Runtime[] | null>(null);
	let failed = $state(false);
	let reveal = $state(false);
	let query = $state('');
	let pm2Own = $state(false);

	// read again every time the window opens: it changes with each restart
	$effect(() => {
		if (open) untrack(() => void load());
	});
	async function load(): Promise<void> {
		processes = null;
		failed = false;
		reveal = false;
		pm2Own = false;
		query = '';
		try {
			const res = await track(fetch(`/api/apps/${encodeURIComponent(appId)}/runtime-env`));
			if (!res.ok) throw new Error(String(res.status));
			processes = ((await res.json()) as { processes: Runtime[] }).processes;
		} catch {
			failed = true;
		}
	}
	const shown = (env: string[]) => splitEnv(env).filter((e) => pm2Own || !isPm2Variable(e.key));
	const anySecret = $derived((processes ?? []).some((p) => splitEnv(p.env).some((e) => e.secret)));
</script>

<!-- shown once there is something to show, at its final size -->
<ViewDialog
	bind:open={() => open && (failed || processes !== null), (v) => (open = v)}
	title={m.apps_runtime_env_title({ name: appName })}
	description={m.apps_runtime_env_desc()}
	size="lg"
	testid="runtime-env"
>
	{#if failed}
		<Muted>{m.apps_runtime_env_failed()}</Muted>
	{:else if !processes?.length}
		<Muted>{m.apps_runtime_env_none()}</Muted>
	{:else}
		<div class="flex flex-wrap items-end gap-4">
			<SearchField
				id="runtime-env-filter"
				address={false}
				label={m.apps_runtime_env_filter()}
				bind:value={query}
			/>
			<SwitchField id="runtime-env-pm2" label={m.apps_runtime_env_pm2()} bind:checked={pm2Own} />
			{#if anySecret}
				<SwitchField id="runtime-env-reveal" label={m.docker_env_reveal()} bind:checked={reveal} />
			{/if}
		</div>
		{#each processes as p (`${p.process}:${p.pid}`)}
			<section class="flex min-w-0 flex-col gap-2" data-testid="runtime-env-process">
				{#if processes.length > 1}
					<h3 class="text-sm font-medium">
						{m.apps_runtime_env_process({ name: p.entry ?? appName, pid: p.pid })}
					</h3>
				{/if}
				<EnvTable
					label={m.apps_runtime_env_process({ name: p.entry ?? appName, pid: p.pid })}
					env={shown(p.env)}
					{reveal}
					{query}
					empty={{
						title: m.docker_env_empty_title(),
						description: m.apps_runtime_env_empty()
					}}
				/>
			</section>
		{/each}
	{/if}
</ViewDialog>
