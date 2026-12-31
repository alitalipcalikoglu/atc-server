<script lang="ts">
	// The connection code of a server: asked for when the window opens, and gone with it.
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import StepGuide from '#lib/components/app/StepGuide.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let { open = $bindable(), user, name }: { open: boolean; user: string; name: string } = $props();

	// svelte-ignore state_referenced_locally
	const asked = new RowActions().run('depotCode', { user }, () => undefined, {
		failed: () => undefined
	});
</script>

<ViewDialog
	bind:open
	title={m.depot_code_title({ name })}
	description={m.depot_code_desc()}
	testid="depot-code"
>
	{#await asked}
		<DialogLoading />
	{:then r}
		{#if r.ok}
			<CommandBlock command={String(r.data.code)} label={m.depot_code()} />
			<StepGuide
				guide={{ steps: [m.depot_code_step_1(), m.depot_code_step_2(), m.depot_code_step_3()] }}
			/>
			<Notice tone="warn" title={m.depot_code_warn_title()}>{m.depot_code_warn()}</Notice>
		{:else}
			<FormError message={r.error} />
		{/if}
	{/await}
</ViewDialog>
