<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// Settings › API: the keys of the REST API (each shown once when made) and what the API offers.
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { endpointLabel } from '#lib/api-docs.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import {
		API_EXPIRY_DAYS,
		API_SECTIONS,
		READ_ONLY_SECTIONS,
		type ApiEndpointView,
		type ApiKeyView,
		type ApiSection
	} from '#lib/api.js';

	let { api }: { api: { keys: ApiKeyView[]; endpoints: ApiEndpointView[]; base: string } } =
		$props();

	type Active =
		| { kind: 'create' }
		| { kind: 'token'; name: string; token: string }
		| { kind: 'revoke'; key: ApiKeyView }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	let name = $state('');
	let expires = $state('90');
	let allowIps = $state('');
	let levels = $state<Record<ApiSection, string>>(
		Object.fromEntries(API_SECTIONS.map((s) => [s, 'none'])) as Record<ApiSection, string>
	);
	const create = (): void => {
		name = '';
		expires = '90';
		allowIps = '';
		levels = Object.fromEntries(
			API_SECTIONS.map((s) => [s, s === 'server' || s === 'jobs' ? 'read' : 'none'])
		) as Record<ApiSection, string>;
		active = { kind: 'create' };
	};

	const sectionLabels: Record<ApiSection, () => string> = {
		server: m.nav_server,
		alerts: m.api_section_alerts,
		sites: m.nav_sites,
		apps: m.nav_apps,
		docker: m.nav_docker,
		databases: m.api_section_databases,
		services: m.api_section_services,
		backups: m.nav_backups,
		jobs: m.api_section_jobs
	};
	const levelOptions = (s: ApiSection) => [
		{ value: 'none', label: m.api_level_none() },
		{ value: 'read', label: m.api_level_read() },
		...(READ_ONLY_SECTIONS.includes(s) ? [] : [{ value: 'write', label: m.api_level_write() }])
	];
	const expiryOptions = API_EXPIRY_DAYS.map((value) => ({
		value,
		label:
			value === 'never'
				? m.api_expires_never()
				: value === '1'
					? m.api_expires_one_day()
					: m.api_expires_days({ days: value })
	}));
	const scopeText = (k: ApiKeyView): string =>
		k.scopes
			.map((s) => {
				const [section, level] = s.split(':') as [ApiSection, 'read' | 'write'];
				return m.api_scope_item({
					section: sectionLabels[section](),
					level: level === 'write' ? m.api_level_write() : m.api_level_read()
				});
			})
			.join(', ');
	const curl = (token: string): string =>
		`curl -H "Authorization: Bearer ${token}" ${api.base}/server`;
</script>

{#snippet keyCell(k: ApiKeyView)}
	<span class="font-medium break-words">{k.name}</span>
	<span class="font-mono text-sm text-muted-foreground">{k.prefix}…</span>
{/snippet}

{#snippet usedCell(k: ApiKeyView)}
	<div class="flex min-w-0 flex-col items-start gap-1">
		{#if k.expired}
			<StatusBadge tone="err" text={m.api_expired()} />
		{:else if k.expiresAt}
			<Muted as="span">{m.api_expires_at({ time: formatDateTime(k.expiresAt) })}</Muted>
		{/if}
		<Muted as="span">
			{k.lastUsedAt
				? m.api_last_used({ time: formatDateTime(k.lastUsedAt), ip: k.lastUsedIp ?? '' })
				: m.api_never_used()}
		</Muted>
	</div>
{/snippet}

{#snippet endpointCell(e: ApiEndpointView)}
	<code class="font-mono text-sm wrap-anywhere">{e.method} {e.path}</code>
{/snippet}

<SectionCard title={m.api_keys_title()} description={m.api_keys_desc()}>
	{#snippet tools()}
		<RefreshButton scope="settings" />
		<AddButton label={m.api_key_add()} testid="api-key-add" onclick={create} />
	{/snippet}
	<RecordTable
		label={m.api_keys_title()}
		testid="api-keys"
		items={api.keys}
		empty={{
			icon: KeyRoundIcon,
			title: m.api_keys_empty_title(),
			description: m.api_keys_empty_desc()
		}}
		rowKey={(k: ApiKeyView) => k.id}
		row={(k: ApiKeyView) => ({ 'data-testid': 'api-key-row', 'data-name': k.name })}
		columns={[
			{ label: m.api_col_key(), main: true, wrap: true, cell: keyCell },
			{ label: m.api_col_scopes(), hideBelow: 'md', text: scopeText },
			{ label: m.api_col_used(), cell: usedCell }
		]}
	>
		{#snippet actions(k: ApiKeyView)}
			<RowMenu label={m.api_key_menu({ name: k.name })}>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.api_key_revoke()}
					danger
					onselect={() => (active = { kind: 'revoke', key: k })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

<!-- dup-check: allow card-refresh (the endpoint list ships with the panel, it never changes) -->
<SectionCard title={m.api_docs_title()} description={m.api_docs_desc()} layout="stack">
	<CommandBlock command={api.base} label={m.api_docs_copy_base()} />
	<Muted>{m.api_docs_auth()}</Muted>
	<CommandBlock command={curl('atc_…')} label={m.api_docs_copy_curl()} />
	<div>
		<Button variant="secondary" class="tap" href="{api.base}/openapi.json" target="_blank">
			{m.api_docs_openapi()}
		</Button>
	</div>
	<RecordTable
		label={m.api_docs_title()}
		testid="api-endpoints"
		items={api.endpoints}
		rowKey={(e: ApiEndpointView) => `${e.method} ${e.path}`}
		columns={[
			{ label: m.api_col_endpoint(), main: true, wrap: true, cell: endpointCell },
			{ label: m.api_col_scope(), mono: true, text: (e: ApiEndpointView) => e.scope },
			{ label: m.api_col_summary(), hideBelow: 'md', text: endpointLabel }
		]}
	/>
</SectionCard>

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.api_key_add_title()}
		description={m.api_key_add_desc()}
		action={act('apiKeyCreate')}
		submitLabel={m.api_key_add_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			if (typeof data.token === 'string')
				active = { kind: 'token', name: String(data.name), token: data.token };
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="api-key-name"
				name="name"
				label={m.api_key_name()}
				help={m.api_key_name_help()}
				maxlength={40}
				bind:value={name}
				error={errors.name}
				required
				autofocus
			/>
			<div class="grid gap-4 sm:grid-cols-2" data-testid="api-scopes">
				{#each API_SECTIONS as s (s)}
					<SelectField
						id="api-scope-{s}"
						name="scope_{s}"
						label={sectionLabels[s]()}
						options={levelOptions(s)}
						bind:value={levels[s]}
					/>
				{/each}
			</div>
			<Muted>{m.api_scopes_help()}</Muted>
			<SelectField
				id="api-key-expires"
				name="expires"
				label={m.api_key_expires()}
				options={expiryOptions}
				bind:value={expires}
			/>
			<TextareaField
				id="api-key-ips"
				name="allowIps"
				label={m.api_key_ips()}
				help={m.api_key_ips_help()}
				rows={3}
				mono
				bind:value={allowIps}
				error={errors.allowIps}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'token'}
	{@const shown = active}
	<Dialog.Root bind:open={dialogs.token.open}>
		<Dialog.Content>
			<Dialog.Header>
				<Dialog.Title>{m.api_token_title({ name: shown.name })}</Dialog.Title>
				<Dialog.Description>{m.api_token_desc()}</Dialog.Description>
			</Dialog.Header>
			<div class="flex min-w-0 flex-col gap-4" data-testid="api-token">
				<Notice tone="warn" title={m.api_token_once_title()}>{m.api_token_once_desc()}</Notice>
				<CommandBlock command={shown.token} label={m.api_token_copy()} />
				<Muted>{m.api_token_try()}</Muted>
				<CommandBlock command={curl(shown.token)} label={m.api_docs_copy_curl()} />
			</div>
			<Dialog.Footer>
				<Button variant="secondary" class="tap" onclick={() => (active = null)}>
					{m.api_token_close()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{:else if active?.kind === 'revoke'}
	{@const k = active.key}
	<FormDialog
		bind:open={dialogs.revoke.open}
		danger
		title={m.api_key_revoke_title({ name: k.name })}
		description={m.api_key_revoke_desc({ name: k.name })}
		action={act('apiKeyRevoke')}
		fields={{ id: k.id }}
		submitLabel={m.api_key_revoke_submit()}
		onsuccess={() => toast.success(m.api_key_revoked({ name: k.name }))}
	/>
{/if}
