<script lang="ts">
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { SITE_KINDS, type SiteKind, type SiteValues } from '#lib/sites.js';

	let {
		values = $bindable(),
		apps,
		errors = {},
		idPrefix,
		savedKind
	}: {
		values: SiteValues;
		apps: readonly { id: string; name: string }[];
		errors?: Record<string, string>;
		/** Distinguishes element ids when two forms can be on screen. */
		idPrefix: string;
		/** Kind of the site being edited: changing it says what happens to the files. */
		savedKind?: SiteKind;
	} = $props();

	const kindLabels: Record<SiteKind, () => string> = {
		static: m.sites_kind_static,
		proxy: m.sites_kind_proxy,
		app: m.sites_kind_app
	};
	const appName = $derived(apps.find((a) => a.id === values.appId)?.name ?? '');
</script>

<TextField
	id="{idPrefix}-name"
	name="name"
	label={m.sites_field_name()}
	error={errors.name}
	bind:value={values.name}
	required
/>
<div class="flex min-w-0 flex-col gap-1.5">
	<Label for="{idPrefix}-domains">{m.sites_field_domains()}</Label>
	<Textarea
		id="{idPrefix}-domains"
		name="domains"
		rows={2}
		required
		aria-invalid={errors.domains ? true : undefined}
		bind:value={values.domains}
	/>
	{#if errors.domains}
		<p class="text-sm text-destructive">{errors.domains}</p>
	{:else}
		<p class="text-sm text-muted-foreground">{m.sites_field_domains_help()}</p>
	{/if}
</div>
<div class="flex min-w-0 flex-col gap-1.5">
	<Label for="{idPrefix}-kind">{m.sites_field_kind()}</Label>
	<input type="hidden" name="kind" value={values.kind} />
	<Select.Root type="single" bind:value={() => values.kind, (v) => (values.kind = v)}>
		<Select.Trigger id="{idPrefix}-kind" class="tap w-full">
			{kindLabels[values.kind]()}
		</Select.Trigger>
		<Select.Content>
			{#each SITE_KINDS as kind (kind)}
				<Select.Item value={kind} label={kindLabels[kind]()} />
			{/each}
		</Select.Content>
	</Select.Root>
	{#if savedKind && savedKind !== values.kind && (savedKind === 'static' || values.kind === 'static')}
		<p class="text-sm text-muted-foreground">
			{savedKind === 'static' ? m.sites_kind_from_static() : m.sites_kind_to_static()}
		</p>
	{/if}
</div>
{#if values.kind === 'proxy'}
	<TextField
		id="{idPrefix}-upstream"
		name="upstream"
		label={m.sites_field_upstream()}
		help={m.sites_field_upstream_help()}
		error={errors.upstream}
		bind:value={values.upstream}
		required
	/>
{:else if values.kind === 'app'}
	<div class="flex min-w-0 flex-col gap-1.5">
		<Label for="{idPrefix}-app">{m.sites_field_app()}</Label>
		<input type="hidden" name="appId" value={values.appId} />
		<Select.Root type="single" bind:value={() => values.appId, (v) => (values.appId = v)}>
			<Select.Trigger
				id="{idPrefix}-app"
				class="tap w-full"
				aria-invalid={errors.appId ? true : undefined}
			>
				{appName || m.sites_field_app_placeholder()}
			</Select.Trigger>
			<Select.Content>
				{#each apps as a (a.id)}
					<Select.Item value={a.id} label={a.name} />
				{/each}
			</Select.Content>
		</Select.Root>
		{#if errors.appId}
			<p class="text-sm text-destructive">{errors.appId}</p>
		{:else if apps.length === 0}
			<p class="text-sm text-muted-foreground">{m.sites_field_app_none()}</p>
		{/if}
	</div>
{/if}
<div class="flex min-h-9 items-center gap-2">
	<input type="hidden" name="tls" value={values.tls ? 'auto' : 'none'} />
	<Switch id="{idPrefix}-tls" bind:checked={values.tls} />
	<Label for="{idPrefix}-tls">{m.sites_field_tls()}</Label>
</div>
{#if values.kind === 'static'}
	<div class="flex min-h-9 items-center gap-2">
		<input type="hidden" name="spa" value={values.spa ? '1' : '0'} />
		<Switch id="{idPrefix}-spa" bind:checked={values.spa} />
		<Label for="{idPrefix}-spa">{m.sites_field_spa()}</Label>
	</div>
{/if}
