<script lang="ts">
	import NodeLtsNote from '#lib/components/apps/NodeLtsNote.svelte';
	// Create form: reads the repository and fills in what it asks for (Node version, variables of
	// its example env file, paths that have to outlive a release). Every suggestion names its file
	// and stays editable; nothing is saved before the form is.
	import type { AppValues } from '#lib/apps.js';
	import { generatePassword, randomBase64 } from '#lib/backups.js';
	import { href } from '#lib/href.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { RepoProfile } from '#lib/server/apps/repo-profile.js';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import JobLog from '#lib/components/app/JobLog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { values = $bindable(), idPrefix }: { values: AppValues; idPrefix: string } = $props();

	type NodeChoice = {
		range: string;
		source: string;
		version: string | null;
		installed: boolean;
		lts: boolean;
	};
	type PhpChoice = {
		range: string;
		source: string;
		dir: string;
		version: string | null;
		installed: boolean;
	};
	type Found = {
		profile: RepoProfile | null;
		node: NodeChoice | null;
		php: PhpChoice | null;
		reason: string | null;
	};

	const verbs = new RowActions();
	let error = $state<string | null>(null);
	let found = $state<Found | null>(null);
	let env = $state<{ key: string; value: string; help: string }[]>([]);
	let shared = $state<string[]>([]);

	// what the form sends: the hidden fields follow the edited suggestions
	$effect(() => {
		values.env = env.map((e) => `${e.key}=${JSON.stringify(e.value)}`).join('\n');
	});
	$effect(() => {
		values.sharedPaths = shared.join('\n');
	});

	const ready = $derived(
		values.sourceKind === 'account'
			? !!values.repo && !!values.branch
			: !!values.url && !!values.branch
	);

	// the Node version the repository asks for, downloaded now instead of at the first deploy
	let nodeJob = $state<string | null>(null);
	async function installNode(version: string): Promise<void> {
		await verbs.run(
			'install',
			{ version },
			(data) => {
				const id = (data as { jobId?: unknown }).jobId;
				nodeJob = typeof id === 'string' && id ? id : null;
			},
			{ failed: (e) => (error = e) }
		);
	}
	function nodeInstalled(ok: boolean): void {
		if (ok && found?.node) found.node = { ...found.node, installed: true };
	}

	async function inspect(): Promise<void> {
		error = null;
		const fields = {
			sourceKind: values.sourceKind,
			url: values.url,
			branch: values.branch,
			accountId: values.accountId,
			repo: values.repo,
			submodules: values.submodules ? '1' : '0',
			rootDir: values.rootDir
		};
		await verbs.run('inspect', fields, (data) => void take(data as unknown as Found), {
			failed: (e) => (error = e)
		});
	}

	function take(f: Found): void {
		found = f;
		nodeJob = null;
		env = (f.profile?.env ?? []).map((e) => ({
			key: e.key,
			value: !e.secret ? e.example : e.form === 'base64' ? randomBase64(32) : generatePassword(48),
			help: e.secret
				? m.apps_inspect_env_secret({ source: e.source })
				: m.apps_inspect_from({ source: e.source })
		}));
		shared = (f.profile?.sharedPaths ?? []).map((p) => p.path);
		if (f.node?.version) values.nodeVersion = f.node.version;
		// what the repository is, whatever was chosen before it was read
		values.runtime = f.php ? 'php' : 'node';
		if (f.php) values.phpDir = f.php.dir;
		if (f.php?.version) values.phpVersion = f.php.version;
	}
</script>

<div class="flex min-w-0 flex-col gap-3" data-testid="repo-suggestions">
	<div class="flex flex-wrap items-center gap-3">
		<LoadingButton
			type="button"
			variant="outline"
			class="tap"
			loading={verbs.busy()}
			disabled={!ready}
			onclick={() => void inspect()}
		>
			{m.apps_inspect()}
		</LoadingButton>
		<Muted>{m.apps_inspect_help()}</Muted>
	</div>
	{#if error}
		<Notice tone="err" title={error} />
	{:else if found && !found.profile}
		<Notice
			tone="warn"
			title={found.reason === 'needs_key'
				? m.apps_inspect_needs_key()
				: m.apps_inspect_unreachable()}
		/>
	{:else if found?.profile}
		{@const p = found.profile}
		<div class="flex min-w-0 flex-col gap-4 rounded-md border p-4">
			{#if p.folders.length}
				<SelectField
					id="{idPrefix}-folder"
					name=""
					label={m.apps_inspect_folders()}
					help={m.apps_inspect_folders_help()}
					placeholder={m.apps_inspect_folders_pick()}
					options={p.folders.map((f) => ({ value: f, label: f }))}
					bind:value={
						() => '',
						(f) => {
							values.rootDir = f;
							void inspect();
						}
					}
				/>
			{/if}
			{#if !p.isNode && !p.php && p.builtAs}
				<Notice
					tone="warn"
					title={m.apps_inspect_built_as({ language: p.builtAs === 'go' ? 'Go' : 'Python' })}
					testid="inspect-built-as"
				>
					<a href={href('/docker?tab=stacks')} class="underline underline-offset-4">
						{m.apps_inspect_built_open()}
					</a>
				</Notice>
			{:else if !p.isNode && !p.php && !p.folders.length}
				<Notice tone="warn" title={m.apps_inspect_not_node()} />
			{/if}
			{#if found.php}
				{@const php = found.php}
				<p class="text-sm" data-testid="inspect-php">
					{php.version === null
						? m.apps_inspect_php_none({ range: php.range, source: php.source })
						: php.installed
							? m.apps_inspect_php({ version: php.version, source: php.source })
							: m.apps_inspect_php_install({ version: php.version, source: php.source })}
				</p>
			{:else if p.isNode || !p.builtAs}
				<p class="text-sm" data-testid="inspect-node">
					{#if found.node?.version}
						{found.node.installed
							? m.apps_inspect_node_installed({
									range: found.node.range,
									source: found.node.source,
									version: found.node.version
								})
							: m.apps_inspect_node_download({
									range: found.node.range,
									source: found.node.source,
									version: found.node.version
								})}
					{:else if found.node}
						{m.apps_inspect_node_none({ range: found.node.range, source: found.node.source })}
					{:else}
						{m.apps_inspect_node_any()}
					{/if}
				</p>
			{/if}
			{#if found.node?.version}
				<NodeLtsNote version={found.node.version} lts={found.node.lts} />
			{/if}
			{#if nodeJob}
				<!-- the download stays in view when it ends: what was done, and that it went well -->
				<JobLog jobId={nodeJob} onend={(ok: boolean) => nodeInstalled(ok)} logClass="h-40" />
			{:else if found.node?.version && !found.node.installed}
				{@const version = found.node.version}
				<div>
					<LoadingButton
						type="button"
						variant="secondary"
						class="tap"
						loading={verbs.busy('install')}
						onclick={() => void installNode(version)}
					>
						{m.apps_inspect_node_install({ version })}
					</LoadingButton>
				</div>
			{/if}
			{#if p.isNode}<p class="text-sm">
					{m.apps_inspect_pm({ name: p.packageManager.name, source: p.packageManager.source })}
				</p>{/if}
			{#if env.length}
				<div class="flex min-w-0 flex-col gap-3">
					<span class="text-sm font-medium">{m.apps_inspect_env()}</span>
					{#each env as e, i (e.key)}
						<TextField
							id="{idPrefix}-env-{i}"
							name=""
							label={e.key}
							help={e.help}
							bind:value={e.value}
						/>
					{/each}
				</div>
			{/if}
			{#if p.sharedPaths.length}
				<div class="flex min-w-0 flex-col gap-1.5">
					<span class="text-sm font-medium">{m.apps_field_shared_paths()}</span>
					<CheckboxList
						id="{idPrefix}-shared"
						options={p.sharedPaths.map((s) => ({
							value: s.path,
							label: m.apps_inspect_shared_item({ path: s.path, source: s.source })
						}))}
						bind:selected={shared}
					/>
					<Muted>{m.apps_inspect_shared_help()}</Muted>
				</div>
			{/if}
			{#if !env.length && !p.sharedPaths.length}
				<Muted>{m.apps_inspect_nothing()}</Muted>
			{/if}
		</div>
	{/if}
	<input type="hidden" name="env" value={values.env ?? ''} />
	<input type="hidden" name="sharedPaths" value={values.sharedPaths} />
</div>
