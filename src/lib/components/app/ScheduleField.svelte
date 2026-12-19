<script lang="ts">
	// A schedule: a ready-made choice or a cron expression typed in, with the next times it fires
	// (asked from the server while it is edited). Backups › Plan and the scheduled tasks use it.
	import { untrack } from 'svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { cronPreview } from '#lib/cron-preview.svelte.js';
	import { formatDateTime } from '#lib/format.js';
	import { syncForm } from '#lib/form-sync.svelte.js';

	let {
		id,
		name,
		presetName,
		presetLabel,
		label,
		options,
		presetCron,
		presetFor,
		saved,
		savedRuns,
		count,
		describe,
		emptyHelp,
		invalidHelp,
		error,
		required = false,
		testid,
		value = $bindable('')
	}: {
		id: string;
		/** The cron field's name. */
		name: string;
		presetName: string;
		presetLabel: string;
		label: string;
		options: readonly { value: string; label: string }[];
		/** The expression of a ready-made choice; undefined for "custom". */
		presetCron: (preset: string) => string | undefined;
		presetFor: (cron: string) => string;
		/** The stored expression and its next runs, shown until the field is edited. */
		saved: string;
		savedRuns: readonly string[];
		count: number;
		/** The help text for the next runs, already formatted. */
		describe: (times: string[]) => string;
		emptyHelp: string;
		invalidHelp: string;
		error?: string;
		required?: boolean;
		testid?: string;
		value?: string;
	} = $props();

	let preset = $state('custom');
	syncForm(
		() => saved,
		(c) => {
			value = c;
			preset = presetFor(c);
		}
	);

	// how many runs to show is fixed for the life of the field
	const preview = cronPreview(
		() => value,
		() => ({ expr: saved, runs: [...savedRuns] }),
		untrack(() => count)
	);
	const help = $derived(
		!preview.valid
			? invalidHelp
			: preview.runs.length > 0
				? describe(preview.runs.map(formatDateTime))
				: emptyHelp
	);
</script>

<SelectField
	id="{id}-preset"
	name={presetName}
	label={presetLabel}
	{options}
	bind:value={
		() => preset,
		(v) => {
			preset = v;
			const c = presetCron(v);
			if (c !== undefined) value = c;
		}
	}
/>
{#if preset === 'custom'}
	<TextField {id} {name} {label} {help} {error} {required} bind:value />
{:else}
	<input type="hidden" {name} {value} />
	{#if value}
		<Muted data-testid={testid}>{help}</Muted>
	{/if}
{/if}
