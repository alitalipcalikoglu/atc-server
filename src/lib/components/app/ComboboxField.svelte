<script lang="ts">
	// Searchable single select for long lists (repositories): a popover with a filter box and a plain
	// option list (no cmdk: it writes inline style attributes the CSP forbids). The value travels as a
	// hidden input so the field posts like a plain select.
	import CheckIcon from '@lucide/svelte/icons/check';
	import ChevronsUpDownIcon from '@lucide/svelte/icons/chevrons-up-down';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { cn } from '#lib/utils.js';
	import Muted from '#lib/components/app/Muted.svelte';

	export type ComboboxOption = { value: string; label: string; hint?: string };

	let {
		id,
		name,
		label,
		options,
		value = $bindable(''),
		placeholder,
		emptyText,
		loadingText,
		loading = false,
		disabled = false,
		help,
		error,
		onchange
	}: {
		id: string;
		name: string;
		label: string;
		options: readonly ComboboxOption[];
		value?: string;
		/** Shown on the trigger and in the search box while nothing is picked. */
		placeholder: string;
		emptyText: string;
		loadingText?: string;
		loading?: boolean;
		disabled?: boolean;
		help?: string;
		error?: string;
		onchange?: (value: string) => void;
	} = $props();

	let open = $state(false);
	let query = $state('');
	const current = $derived(options.find((o) => o.value === value));
	const shown = $derived(
		query.trim()
			? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
			: options
	);

	function pick(v: string): void {
		value = v;
		open = false;
		query = '';
		onchange?.(v);
	}
	function onkeydown(e: KeyboardEvent): void {
		if (e.key === 'Enter' && shown.length > 0) {
			e.preventDefault();
			pick(shown[0].value);
		}
	}
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<input type="hidden" {name} {value} />
	<Popover.Root bind:open>
		<Popover.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					{id}
					type="button"
					variant="outline"
					role="combobox"
					aria-expanded={open}
					aria-invalid={error ? true : undefined}
					disabled={disabled || loading}
					class="tap w-full justify-between font-normal"
				>
					<span class={cn('min-w-0 truncate', !current && 'text-muted-foreground')}>
						{loading ? (loadingText ?? placeholder) : (current?.label ?? placeholder)}
					</span>
					<ChevronsUpDownIcon class="opacity-50" />
				</Button>
			{/snippet}
		</Popover.Trigger>
		<Popover.Content class="flex w-(--bits-popover-anchor-width) flex-col gap-2 p-2" align="start">
			<!-- dup-check: allow unnamed-field (the filter of the field's own choices) -->
			<Input
				type="text"
				{placeholder}
				aria-label={placeholder}
				bind:value={query}
				{onkeydown}
				autofocus
			/>
			<ul class="max-h-64 overflow-y-auto" role="listbox" aria-label={label}>
				{#each shown as o (o.value)}
					<li role="option" aria-selected={o.value === value}>
						<button
							type="button"
							class="tap flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
							onclick={() => pick(o.value)}
						>
							<CheckIcon class={cn('size-4 shrink-0', o.value !== value && 'text-transparent')} />
							<span class="min-w-0 truncate">{o.label}</span>
							{#if o.hint}
								<span class="ml-auto shrink-0 text-xs text-muted-foreground">{o.hint}</span>
							{/if}
						</button>
					</li>
				{:else}
					<li class="px-2 py-4 text-center text-sm text-muted-foreground">{emptyText}</li>
				{/each}
			</ul>
		</Popover.Content>
	</Popover.Root>
	{#if error}
		<p class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted>{help}</Muted>
	{/if}
</div>
