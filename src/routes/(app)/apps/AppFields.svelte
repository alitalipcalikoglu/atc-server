<script lang="ts">
	import { untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import SizeField from '#lib/components/app/SizeField.svelte';
	import { formatBytes } from '#lib/format.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import FieldGroup from '#lib/components/app/FieldGroup.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import Disclosure from '#lib/components/app/Disclosure.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { diskLimitMb, type AppValues } from '#lib/apps.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import SourceFields from '#lib/components/app/SourceFields.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import QuotaDialog from '#lib/components/disk/QuotaDialog.svelte';
	import type { QuotaStatus } from '#lib/server/host/disk-quota.js';
	import type { PhpVersionView } from '#lib/server/apps/php-runtimes.js';
	import PhpFields from './PhpFields.svelte';
	import PhpLimits from './PhpLimits.svelte';
	import WordpressFields from './WordpressFields.svelte';
	import RepoSuggestions from './RepoSuggestions.svelte';

	const SYSTEM = 'system';

	let {
		values = $bindable(),
		runtimes,
		php,
		accounts = [],
		databases = [],
		errors = {},
		idPrefix,
		mode,
		cards = false,
		diskUsedBytes = null,
		quota = null
	}: {
		/** The server's disk quota: off offers to turn it on here, before a limit is refused. */
		quota?: QuotaStatus | null;
		values: AppValues;
		/** Installed Node versions. */
		runtimes: readonly string[];
		/** Every PHP version there is to pick, installed or not. */
		php: readonly PhpVersionView[];
		/** Accounts a repository can be picked from (create mode). */
		accounts?: readonly AccountOption[];
		/** Databases a new WordPress can use (create mode). */
		databases?: readonly { id: string; name: string }[];
		errors?: Record<string, string>;
		/** Distinguishes element ids when two forms can be on screen. */
		idPrefix: string;
		/** A new app picks its source; an existing one has more settings and keeps its source. */
		mode: 'create' | 'edit';
		/** Each group as its own card, two to a row (the settings tab); the dialog keeps one column. */
		cards?: boolean;
		/** What the app's user takes on disk now, when quota counts it (edit mode). */
		diskUsedBytes?: number | null;
	} = $props();

	// a limit under what is already there is allowed, but the app can then write nothing more
	const diskWarning = $derived.by(() => {
		const mb = diskLimitMb(values.diskLimit, values.diskLimitUnit);
		if (diskUsedBytes === null || mb === null || Number.isNaN(mb)) return undefined;
		return mb * 1024 * 1024 < diskUsedBytes
			? m.apps_field_disk_limit_below({ used: formatBytes(diskUsedBytes) })
			: undefined;
	});

	/** As the page showed it: the action tells by it whether the field was changed. */
	const nodeVersionWas = untrack(() => values.nodeVersion);

	const startOptions = [
		{ value: 'auto' as const, label: m.apps_start_auto() },
		{ value: 'script' as const, label: m.apps_start_script() },
		{ value: 'command' as const, label: m.apps_start_command() },
		{ value: 'static' as const, label: m.apps_start_static() }
	];
	const startHelp = {
		auto: m.apps_start_auto_help,
		script: m.apps_start_script_help,
		command: m.apps_start_command_help,
		static: m.apps_start_static_help
	};
	const execLabels = { fork: m.apps_exec_fork, cluster: m.apps_exec_cluster };
	const onPhp = $derived(values.runtime === 'php');
	/** The panel brings the files and knows every other setting. */
	const wordpress = $derived(values.runtime === 'wordpress');
	const cluster = $derived(Number(values.instances) > 1);
	// a card is half the width: its fields stack
	const cols = $derived(mode === 'edit' && !cards ? 2 : 1);
	// a version the app uses but that was removed from the server still shows in the list
	const versions = $derived(
		values.nodeVersion && !runtimes.includes(values.nodeVersion)
			? [...runtimes, values.nodeVersion]
			: runtimes
	);

	// in the dialog the process and the rarely needed settings start closed, unless one of their
	// fields has a problem to show
	let process = $state(false);
	let advanced = $state(false);
	$effect(() => {
		if (errors.script || errors.startCommand || errors.staticDir || errors.instances)
			process = true;
		if (errors.phpMemory || errors.phpUpload || errors.phpSeconds || errors.phpChildren)
			process = true;
		if (errors.healthPath || errors.diskLimit || errors.sharedPaths || errors.rootDir)
			advanced = true;
		// a folder picked from the repository's suggestions must be seen
		if (values.rootDir) advanced = true;
	});
	let quotaOpen = $state(false);
</script>

{#snippet appGroup()}
	<FieldGroup
		id="{idPrefix}-app"
		title={m.apps_group_app()}
		description={m.apps_group_app_desc()}
		{cols}
		card={cards}
	>
		<TextField
			id="{idPrefix}-name"
			name="name"
			label={m.apps_field_name()}
			error={errors.name}
			bind:value={values.name}
			required
		/>
		<SelectField
			id="{idPrefix}-runtime"
			name="runtime"
			label={m.apps_field_runtime()}
			help={wordpress ? m.apps_wp_help() : m.apps_field_runtime_help()}
			options={[
				{ value: 'node', label: 'Node.js' },
				{ value: 'php', label: 'PHP' },
				...(mode === 'create'
					? [{ value: 'wordpress' as const, label: m.apps_runtime_wordpress() }]
					: [])
			]}
			bind:value={values.runtime}
		/>
		{#if wordpress}
			<PhpFields bind:values {php} {errors} {idPrefix} folder={false} />
			<WordpressFields bind:values {databases} {errors} {idPrefix} />
		{:else if onPhp}
			<PhpFields bind:values {php} {errors} {idPrefix} />
		{:else}
			<div class="flex min-w-0 flex-col gap-1.5">
				<Label for="{idPrefix}-node">{m.apps_field_node()}</Label>
				<input type="hidden" name="nodeVersion" value={values.nodeVersion} />
				{#if mode === 'edit'}
					<input type="hidden" name="nodeVersionWas" value={nodeVersionWas} />
				{/if}
				<Select.Root
					type="single"
					bind:value={
						() => values.nodeVersion || SYSTEM, (v) => (values.nodeVersion = v === SYSTEM ? '' : v)
					}
				>
					<Select.Trigger id="{idPrefix}-node" class="tap w-full">
						{values.nodeVersion || m.apps_node_system()}
					</Select.Trigger>
					<Select.Content>
						<Select.Item value={SYSTEM} label={m.apps_node_system()} />
						{#each versions as v (v)}
							<Select.Item value={v} label={v} />
						{/each}
					</Select.Content>
				</Select.Root>
				{#if errors.nodeVersion}
					<p class="text-sm text-destructive">{errors.nodeVersion}</p>
				{:else}
					<Muted>{m.apps_field_node_help()}</Muted>
				{/if}
			</div>
		{/if}
		<div class={['flex min-w-0 flex-col gap-4', cols === 2 && 'sm:col-span-2']}>
			{#if mode === 'create' && !wordpress}
				<SourceFields bind:values {accounts} {errors} {idPrefix} archive submodules={false} />
			{/if}
			{#if mode === 'create' && !wordpress && values.sourceKind !== 'archive'}
				<RepoSuggestions bind:values {idPrefix} />
			{/if}
		</div>
	</FieldGroup>
{/snippet}

{#snippet processGroup()}
	<FieldGroup
		id="{idPrefix}-process"
		title={m.apps_group_process()}
		description={m.apps_group_process_desc()}
		{cols}
		card={cards}
	>
		{#if onPhp}
			<PhpLimits bind:values {errors} {idPrefix} />
		{:else}
			<SelectField
				id="{idPrefix}-start-mode"
				name="startMode"
				label={m.apps_field_start_mode()}
				help={startHelp[values.startMode]()}
				options={startOptions}
				bind:value={values.startMode}
			/>
			{#if values.startMode === 'script'}
				<TextField
					id="{idPrefix}-script"
					name="script"
					label={m.apps_field_script()}
					help={m.apps_field_script_help()}
					error={errors.script}
					bind:value={values.script}
					required
				/>
				{#if mode === 'edit'}
					<TextField
						id="{idPrefix}-args"
						name="args"
						label={m.apps_field_args()}
						help={m.apps_field_args_help()}
						error={errors.args}
						bind:value={values.args}
					/>
				{/if}
			{:else if values.startMode === 'command'}
				<TextField
					id="{idPrefix}-start-command"
					name="startCommand"
					label={m.apps_field_start_command()}
					help={m.apps_field_start_command_help()}
					error={errors.startCommand}
					bind:value={values.startCommand}
					required
				/>
			{:else if values.startMode === 'static'}
				<TextField
					id="{idPrefix}-static-dir"
					name="staticDir"
					label={m.apps_field_static_dir()}
					help={m.apps_field_static_dir_help()}
					error={errors.staticDir}
					bind:value={values.staticDir}
					required
				/>
			{/if}
			<NumberField
				id="{idPrefix}-instances"
				name="instances"
				label={m.apps_field_instances()}
				help={m.apps_field_instances_help()}
				error={errors.instances}
				min={1}
				max={32}
				bind:value={values.instances}
				required
			/>
			<div class="flex min-w-0 flex-col gap-1.5">
				<Label for="{idPrefix}-exec">{m.apps_field_exec()}</Label>
				<input type="hidden" name="execMode" value={values.execMode} />
				<Select.Root
					type="single"
					disabled={!cluster}
					bind:value={() => values.execMode, (v) => (values.execMode = v)}
				>
					<Select.Trigger id="{idPrefix}-exec" class="tap w-full">
						{execLabels[values.execMode]()}
					</Select.Trigger>
					<Select.Content>
						<Select.Item value="fork" label={m.apps_exec_fork()} />
						<Select.Item value="cluster" label={m.apps_exec_cluster()} />
					</Select.Content>
				</Select.Root>
				<Muted>
					{cluster ? m.apps_field_exec_help() : m.apps_field_exec_single()}
				</Muted>
			</div>
		{/if}
		{#if mode === 'edit'}
			<NumberField
				id="{idPrefix}-max-memory"
				name="maxMemoryMb"
				label={m.apps_field_max_memory()}
				help={m.apps_field_max_memory_help()}
				error={errors.maxMemoryMb}
				suffix="MB"
				min={16}
				max={65536}
				step={16}
				bind:value={values.maxMemoryMb}
			/>
		{/if}
	</FieldGroup>
{/snippet}

{#snippet healthGroup()}
	<FieldGroup
		id="{idPrefix}-health"
		title={m.apps_group_health()}
		description={m.apps_group_health_desc()}
		{cols}
		card={cards}
	>
		<TextField
			id="{idPrefix}-health"
			name="healthPath"
			label={m.apps_field_health_path()}
			help={m.apps_field_health_path_help()}
			error={errors.healthPath}
			bind:value={values.healthPath}
		/>
		{#if mode === 'edit'}
			<NumberField
				id="{idPrefix}-health-timeout"
				name="healthTimeoutSec"
				label={m.apps_field_health_timeout()}
				help={m.apps_field_health_timeout_help()}
				error={errors.healthTimeoutSec}
				suffix={m.apps_unit_seconds()}
				min={5}
				max={600}
				bind:value={values.healthTimeoutSec}
				required
			/>
			<TextField
				id="{idPrefix}-health-statuses"
				name="healthStatuses"
				label={m.apps_field_health_statuses()}
				help={m.apps_field_health_statuses_help()}
				error={errors.healthStatuses}
				bind:value={values.healthStatuses}
				required
			/>
		{/if}
	</FieldGroup>
{/snippet}

{#snippet advancedGroup()}
	<FieldGroup
		id="{idPrefix}-advanced"
		title={m.apps_group_advanced()}
		description={m.apps_group_advanced_desc()}
		{cols}
		card={cards}
	>
		<!-- most repositories hold the app at their top: asked here, not among the first fields -->
		<div class={cols === 2 ? 'sm:col-span-2' : ''}>
			<TextField
				id="{idPrefix}-root-dir"
				name="rootDir"
				label={m.apps_field_root_dir()}
				help={mode === 'edit' ? m.apps_field_root_dir_edit_help() : m.apps_field_root_dir_help()}
				error={errors.rootDir}
				bind:value={values.rootDir}
			/>
		</div>
		{#if mode === 'create' && values.sourceKind === 'account'}
			<SwitchField
				id="{idPrefix}-submodules"
				name="submodules"
				values={['1', '0']}
				label={m.apps_field_submodules()}
				help={m.apps_field_submodules_help()}
				bind:checked={values.submodules}
			/>
		{/if}
		<SizeField
			id="{idPrefix}-disk-limit"
			name="diskLimit"
			label={m.apps_field_disk_limit()}
			help={m.apps_field_disk_limit_help()}
			error={errors.diskLimit}
			warning={diskWarning}
			bind:value={values.diskLimit}
			bind:unit={values.diskLimitUnit}
			minBytes={16 * 1024 ** 2}
		/>
		{#if quota?.state === 'off'}
			<div class="flex min-w-0 flex-wrap items-center gap-3" data-testid="disk-limit-quota-off">
				<Muted as="span">{m.apps_disk_limit_quota_off()}</Muted>
				<Button type="button" variant="secondary" class="tap" onclick={() => (quotaOpen = true)}>
					{m.apps_disk_limit_quota_open()}
				</Button>
			</div>
		{/if}
		<!-- outside the condition: turning quota on must not take its job dialog away -->
		{#if quota}
			<QuotaDialog bind:open={quotaOpen} {quota} />
		{/if}
		{#if mode === 'edit'}
			<div class={cols === 2 ? 'sm:col-span-2' : ''}>
				<TextareaField
					id="{idPrefix}-shared-paths"
					name="sharedPaths"
					label={m.apps_field_shared_paths()}
					help={m.apps_field_shared_paths_help()}
					error={errors.sharedPaths}
					mono
					bind:value={values.sharedPaths}
				/>
			</div>
		{/if}
	</FieldGroup>
{/snippet}

{#snippet groups()}
	{@render appGroup()}
	{#if cards}
		{@render processGroup()}
		{@render healthGroup()}
		{@render advancedGroup()}
	{:else if !wordpress}
		<Disclosure
			label={m.apps_group_process()}
			bind:open={process}
			testid="app-process"
			class="border-t pt-6"
		>
			{@render processGroup()}
		</Disclosure>
		<Disclosure
			label={m.apps_advanced()}
			bind:open={advanced}
			testid="app-advanced"
			class="border-t pt-6"
		>
			{@render healthGroup()}
			{@render advancedGroup()}
		</Disclosure>
	{/if}
{/snippet}

{#if cards}
	<CardGrid>{@render groups()}</CardGrid>
{:else}
	{@render groups()}
{/if}
