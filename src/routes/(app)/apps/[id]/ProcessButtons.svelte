<script lang="ts">
	// The app's process controls as icons at the right end of its tab row, so every tab has them.
	// Restart, reload and start open the app dialogs (`active`); stop asks here.
	import PlayIcon from '@lucide/svelte/icons/play';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SquareIcon from '@lucide/svelte/icons/square';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { act } from '#lib/action-url.js';
	import { canControl, canReload, statusKey, type ActiveApp, type AppSummary } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		app,
		deployed,
		active = $bindable(null)
	}: {
		app: AppSummary;
		/** The app has a current release. */
		deployed: boolean;
		active: ActiveApp;
	} = $props();

	const key = $derived(statusKey(app.process));
	const running = $derived(key === 'online' || key === 'starting');
	// deployed but without a pm2 process (removed, or never started): it can be started
	const startable = $derived(canControl(key) || (key === 'none' && deployed));
</script>

{#if startable}
	<div class="flex items-center gap-2" data-testid="process-buttons">
		{#if canControl(key)}
			<HeaderIconButton
				label={m.apps_restart()}
				icon={RotateCwIcon}
				onclick={() => (active = { kind: 'restart', app })}
			/>
			{#if canReload(app)}
				<HeaderIconButton
					label={m.apps_reload()}
					icon={RefreshCwIcon}
					onclick={() => (active = { kind: 'reload', app })}
				/>
			{/if}
		{/if}
		{#if running}
			<ConfirmForm
				action={act('process')}
				fields={{ id: app.id, action: 'stop' }}
				label={m.apps_stop()}
				title={m.apps_stop_title({ name: app.name })}
				description={m.apps_stop_desc()}
				confirmLabel={m.apps_stop_submit()}
				done={() => m.apps_stop_done({ name: app.name })}
				iconComponent={SquareIcon}
			/>
		{:else}
			<HeaderIconButton
				label={m.apps_start()}
				icon={PlayIcon}
				onclick={() => (active = { kind: 'start', app })}
			/>
		{/if}
	</div>
{/if}
