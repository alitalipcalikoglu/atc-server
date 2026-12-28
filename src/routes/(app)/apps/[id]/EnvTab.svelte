<script lang="ts">
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { onMount, untrack } from 'svelte';
	import { guardUnsaved } from '#lib/unsaved.js';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import InfoIcon from '@lucide/svelte/icons/info';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { NODE_ENV_PRESETS } from '#lib/apps.js';
	import { loaderNames } from '#lib/env-text.js';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';

	let {
		text,
		revision,
		nodeEnv,
		canRestart,
		onrestart
	}: {
		text: string;
		revision: string;
		nodeEnv: string;
		canRestart: boolean;
		onrestart: () => void;
	} = $props();

	let value = $state(untrack(() => text));
	// the text as it was saved last: leaving with another one asks first
	onMount(() => guardUnsaved(() => value !== text));
	const presets: readonly string[] = NODE_ENV_PRESETS;
	let mode = $state(untrack(() => (presets.includes(nodeEnv) ? nodeEnv : 'custom')));
	let custom = $state(untrack(() => (presets.includes(nodeEnv) ? '' : nodeEnv)));
	const modeOptions = [
		...NODE_ENV_PRESETS.map((p) => ({ value: p, label: p })),
		{ value: 'custom', label: m.apps_env_mode_custom() }
	];
	const send = new FormSubmit({
		revision: () => revision,
		onstart: () => (saved = false),
		onok: () => {
			saved = true;
			toast.success(m.apps_env_saved());
		}
	});
	let saved = $state(false);
	const loader = $derived(loaderNames(value));
</script>

<SectionCard title={m.apps_env_title()} description={m.apps_env_desc()}>
	<form
		method="POST"
		action={act('env')}
		class="flex min-w-0 flex-col gap-4"
		use:enhance={send.enhance}
	>
		<FormError message={send.error ?? undefined} />
		<div class="grid gap-4 sm:grid-cols-2">
			<SelectField
				id="app-node-env"
				name="nodeEnv"
				label={m.apps_env_mode()}
				help={m.apps_env_mode_help()}
				options={modeOptions}
				bind:value={mode}
			/>
			{#if mode === 'custom'}
				<TextField
					id="app-node-env-custom"
					name="nodeEnvCustom"
					label={m.apps_env_mode_custom_value()}
					help={m.apps_env_mode_custom_help()}
					error={send.fieldErrors.nodeEnvCustom}
					bind:value={custom}
					required
				/>
			{/if}
		</div>
		<TextareaField
			id="app-env"
			name="env"
			rows={12}
			mono
			plain
			label={m.apps_env_label()}
			help={m.apps_env_help()}
			bind:value
		/>
		{#if loader.length}
			<Notice tone="warn" title={m.apps_env_loader_title()} testid="env-loader">
				{m.apps_env_loader({ keys: loader.join(', ') })}
			</Notice>
		{/if}
		{#if saved}
			<Notice icon={InfoIcon}>{m.apps_env_pending()}</Notice>
		{/if}
		<div class="flex flex-wrap items-center gap-2">
			<LoadingButton type="submit" class="tap" loading={send.busy}>
				{send.busy ? m.action_saving() : m.action_save()}
			</LoadingButton>
			{#if saved && canRestart}
				<Button type="button" variant="secondary" class="tap" onclick={onrestart}>
					{m.apps_env_restart()}
				</Button>
			{/if}
		</div>
	</form>
</SectionCard>
