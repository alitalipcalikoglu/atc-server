<script lang="ts">
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import {
		SITE_KINDS,
		upstreamVerifiedByDefault,
		type SiteKind,
		type SiteValues
	} from '#lib/sites.js';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import type { SiteTarget } from '#lib/docker.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		values = $bindable(),
		apps = [],
		targets,
		containerOnly = false,
		errors = {},
		idPrefix,
		savedKind
	}: {
		values: SiteValues;
		apps?: readonly { id: string; name: string }[];
		/** Containers the site can be bound to. */
		targets: readonly SiteTarget[];
		/** Opened from a container: the kind is not asked. */
		containerOnly?: boolean;
		errors?: Record<string, string>;
		/** Distinguishes element ids when two forms can be on screen. */
		idPrefix: string;
		/** Kind of the site being edited: changing it says what happens to the files. */
		savedKind?: SiteKind;
	} = $props();

	const kindLabels: Record<SiteKind, () => string> = {
		static: m.sites_kind_static,
		proxy: m.sites_kind_proxy,
		app: m.sites_kind_app,
		container: m.sites_kind_container
	};
	const target = $derived(targets.find((t) => t.ref === values.container));
	// a container that is gone for now stays chosen
	const options = $derived([
		...targets.map((t) => ({ value: t.ref, label: t.ref })),
		...(values.container && !target ? [{ value: values.container, label: values.container }] : [])
	]);

	function pickContainer(ref: string): void {
		values.container = ref;
		values.containerPort = String(targets.find((t) => t.ref === ref)?.ports[0] ?? '');
	}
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
		<Muted>{m.sites_field_domains_help()}</Muted>
	{/if}
</div>
{#if containerOnly}
	<input type="hidden" name="kind" value="container" />
{:else}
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
			<Muted>
				{savedKind === 'static' ? m.sites_kind_from_static() : m.sites_kind_to_static()}
			</Muted>
		{/if}
	</div>
{/if}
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
	{#if values.upstream.startsWith('https://')}
		<SwitchField
			id="{idPrefix}-upstream-verify"
			name="upstreamVerify"
			values={['1', '0']}
			label={m.sites_field_upstream_verify()}
			help={m.sites_field_upstream_verify_help()}
			bind:checked={
				() => values.upstreamVerify ?? upstreamVerifiedByDefault(values.upstream),
				(v) => (values.upstreamVerify = v)
			}
		/>
	{/if}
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
			<Muted>{m.sites_field_app_none()}</Muted>
		{/if}
	</div>
{/if}
{#if values.kind === 'container'}
	{#if options.length === 0}
		<Muted>{m.sites_field_container_none()}</Muted>
	{:else}
		<SelectField
			id="{idPrefix}-container"
			name="container"
			label={m.sites_field_container()}
			help={m.sites_field_container_help()}
			error={errors.container}
			{options}
			bind:value={() => values.container, pickContainer}
		/>
		<NumberField
			id="{idPrefix}-container-port"
			name="containerPort"
			label={m.sites_field_container_port()}
			help={target && target.ports.length > 1
				? m.sites_field_container_port_many({ ports: target.ports.join(', ') })
				: m.sites_field_container_port_help()}
			error={errors.containerPort}
			min={1}
			max={65535}
			required
			bind:value={values.containerPort}
		/>
	{/if}
{/if}
<SwitchField
	id="{idPrefix}-tls"
	name="tls"
	values={['auto', 'none']}
	label={m.sites_field_tls()}
	bind:checked={values.tls}
/>
{#if values.kind === 'static'}
	<SwitchField
		id="{idPrefix}-spa"
		name="spa"
		values={['1', '0']}
		label={m.sites_field_spa()}
		bind:checked={values.spa}
	/>
{/if}
