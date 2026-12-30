<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// Store › My templates: templates written in the panel or imported from a source. The editor
	// checks `app.json` against the template schema while typing and previews the install questions
	// it would ask; an imported template opens in it before it is stored. A newer compose file at the
	// source is shown as a difference and taken only on approval.
	import DownloadIcon from '@lucide/svelte/icons/download';
	import FileCodeIcon from '@lucide/svelte/icons/file-code';
	import GitCompareIcon from '@lucide/svelte/icons/git-compare';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toast } from '#lib/toast.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import DiffView from '#lib/components/app/DiffView.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import CodeEditor from '#lib/components/app/CodeEditor.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StoreFields from '#lib/components/store/StoreFields.svelte';
	import StoreTile from '#lib/components/store/StoreTile.svelte';
	import { categoryLabels } from '#lib/components/store/labels.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import {
		sourceAddress,
		TEMPLATE_STARTER,
		templateSchema,
		type OwnTemplateView,
		type TemplateSource
	} from '#lib/store.js';

	let { templates }: { templates: OwnTemplateView[] } = $props();

	type Active =
		| { kind: 'edit'; template: OwnTemplateView | null }
		| { kind: 'import' }
		| { kind: 'review'; template: OwnTemplateView }
		| { kind: 'remove'; template: OwnTemplateView }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	let app = $state('');
	let compose = $state('');
	/** The source of the template being imported (JSON, as the import answered it). */
	let importedSource = $state('');
	const edit = (t: OwnTemplateView | null): void => {
		app = t?.app ?? TEMPLATE_STARTER.app;
		compose = t?.compose ?? TEMPLATE_STARTER.compose;
		importedSource = '';
		active = { kind: 'edit', template: t };
	};
	/** The import read the source: its template opens in the editor, not stored yet. */
	const imported = (data: Record<string, unknown>): void => {
		const text = (v: unknown): string => (typeof v === 'string' ? v : '');
		app = text(data.app);
		compose = text(data.compose);
		importedSource = text(data.source);
		active = { kind: 'edit', template: null };
	};

	const verbs = new RowActions();
	const check = (t: OwnTemplateView) =>
		verbs.run('templateCheck', { id: t.id }, (d) =>
			d.result === 'pending'
				? m.store_source_checked_pending({ id: t.id })
				: d.result === 'error'
					? void toast.error(m.store_source_checked_error({ id: t.id }))
					: d.result === 'skipped'
						? void toast.warning(m.store_source_checked_skipped({ id: t.id }))
						: m.store_source_checked_same({ id: t.id })
		);

	const kindLabel: Record<TemplateSource['kind'], () => string> = {
		image: m.store_source_kind_image,
		git: m.store_source_kind_git,
		url: m.store_source_kind_url
	};
	const nextVersion = (v: string): string => {
		const p = v.split('.').map(Number);
		while (p.length < 3) p.push(0);
		p[2] += 1;
		return p.join('.');
	};

	/** The template as the editor holds it now, or why it is not one. */
	const preview = $derived.by(() => {
		let json: unknown;
		try {
			json = JSON.parse(app);
		} catch (e) {
			return {
				ok: false as const,
				error: m.store_template_error_json({ detail: (e as Error).message })
			};
		}
		const r = templateSchema.safeParse({
			...(typeof json === 'object' && json !== null ? json : {}),
			compose
		});
		if (!r.success) {
			const issue = r.error.issues[0];
			return {
				ok: false as const,
				error: m.store_template_error_schema({
					path: issue.path.join('.') || '-',
					detail: issue.message
				})
			};
		}
		return { ok: true as const, template: r.data };
	});
</script>

{#snippet nameCell(t: OwnTemplateView)}
	<div class="flex min-w-0 items-center gap-3">
		<StoreTile name={t.name} color={t.color} size={32} />
		<div class="flex min-w-0 flex-col">
			<span class="font-medium break-words">{t.name}</span>
			<span class="font-mono text-sm wrap-anywhere text-muted-foreground">{t.id}</span>
		</div>
	</div>
{/snippet}
{#snippet sourceCell(t: OwnTemplateView)}
	{#if t.source}
		<div class="flex min-w-0 flex-col gap-1">
			<div class="flex flex-wrap items-center gap-1.5">
				<span>{kindLabel[t.source.source.kind]()}</span>
				{#if t.pending && t.source.error}
					<StatusBadge tone="warn" text={m.store_source_pending_old()} />
				{:else if t.pending}
					<StatusBadge tone="info" text={m.store_source_pending()} />
				{:else if t.source.error}
					<StatusBadge tone="warn" text={m.store_source_failed()} />
				{/if}
			</div>
			<span class="line-clamp-2 font-mono text-sm wrap-anywhere text-muted-foreground">
				{sourceAddress(t.source.source)}
			</span>
			{#if t.source.error}
				<Muted as="span">{m.store_source_error_line({ error: t.source.error })}</Muted>
			{:else if t.source.checkedAt && t.source.source.kind !== 'image'}
				<Muted as="span">
					{m.store_source_checked_at({ at: formatDateTime(t.source.checkedAt) })}
				</Muted>
			{/if}
		</div>
	{:else}
		<Muted>{m.store_source_none()}</Muted>
	{/if}
{/snippet}

<SectionCard title={m.store_templates_title()} description={m.store_templates_desc()}>
	{#snippet tools()}
		<RefreshButton scope="store" />
		<AddButton
			label={m.store_template_add()}
			testid="store-template-add"
			onclick={() => edit(null)}
		/>
		<HeaderIconButton
			label={m.store_import()}
			icon={DownloadIcon}
			testid="store-template-import"
			onclick={() => (active = { kind: 'import' })}
		/>
	{/snippet}
	<RecordTable
		label={m.store_templates_title()}
		testid="store-templates"
		items={templates}
		empty={{
			icon: FileCodeIcon,
			title: m.store_templates_empty_title(),
			description: m.store_templates_empty_desc()
		}}
		rowKey={(t: OwnTemplateView) => t.id}
		row={(t: OwnTemplateView) => ({ 'data-testid': 'store-template-row', 'data-id': t.id })}
		columns={[
			{ label: m.store_col_template(), main: true, wrap: true, cell: nameCell },
			{ label: m.store_col_version(), text: (t: OwnTemplateView) => t.version },
			{ label: m.store_col_source(), hideBelow: 'md', wrap: true, wide: true, cell: sourceCell },
			{
				label: m.store_col_category(),
				hideBelow: 'md',
				text: (t: OwnTemplateView) => categoryLabels[t.category]()
			}
		]}
	>
		{#snippet actions(t: OwnTemplateView)}
			<RowMenu label={m.store_menu({ name: t.id })}>
				{#if t.pending}
					<RowMenuItem
						icon={GitCompareIcon}
						label={m.store_source_review()}
						onselect={() => (active = { kind: 'review', template: t })}
					/>
				{/if}
				{#if t.source && t.source.source.kind !== 'image'}
					<RowMenuItem
						icon={RefreshCwIcon}
						label={m.store_source_check()}
						disabled={verbs.busy(t.id)}
						onselect={() => check(t)}
					/>
				{/if}
				<RowMenuItem icon={PencilIcon} label={m.action_edit()} onselect={() => edit(t)} />
				<RowMenuItem
					icon={Trash2Icon}
					label={m.store_template_remove()}
					danger
					onselect={() => (active = { kind: 'remove', template: t })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if active?.kind === 'edit'}
	{@const t = active.template}
	<FormDialog
		bind:open={dialogs.edit.open}
		size="lg"
		title={t ? m.store_template_edit_title({ id: t.id }) : m.store_template_add_title()}
		description={importedSource ? m.store_import_review_desc() : m.store_template_edit_desc()}
		action={act('templateSave')}
		fields={{ previous: t?.id ?? '', ...(importedSource ? { source: importedSource } : {}) }}
		submitLabel={m.store_template_save()}
		onsuccess={() => toast.success(m.store_template_saved())}
	>
		{#snippet children(errors: Record<string, string>)}
			<div class="grid min-w-0 gap-4 lg:grid-cols-2">
				<CodeEditor
					id="store-template-app"
					name="app"
					label="app.json"
					help={m.store_template_app_help()}
					language="text"
					rows={18}
					bind:value={app}
					error={errors.app}
				/>
				<CodeEditor
					id="store-template-compose"
					name="compose"
					label="compose.yaml"
					help={m.store_template_compose_help()}
					language="yaml"
					rows={18}
					bind:value={compose}
					error={errors.compose}
				/>
			</div>
			<div class="flex min-w-0 flex-col gap-3 rounded-lg border p-4" data-testid="store-preview">
				<h3 class="font-medium">{m.store_template_preview()}</h3>
				{#if preview.ok}
					<Muted>{m.store_template_preview_desc({ name: preview.template.name })}</Muted>
					{#if preview.template.fields.length}
						<!-- a preview: disabled controls are not sent with the template -->
						<fieldset disabled class="flex min-w-0 flex-col gap-4">
							<StoreFields fields={preview.template.fields} idPrefix="store-preview" />
						</fieldset>
					{:else}
						<Muted>{m.store_template_preview_none()}</Muted>
					{/if}
				{:else}
					<Notice tone="err" title={m.store_template_invalid()}>{preview.error}</Notice>
				{/if}
			</div>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'import'}
	<FormDialog
		bind:open={dialogs.import.open}
		title={m.store_import_title()}
		description={m.store_import_desc()}
		action={act('templateImport')}
		submitLabel={m.store_import_submit()}
		onsuccess={imported}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="store-import-address"
				name="address"
				label={m.store_import_address()}
				help={m.store_import_address_help()}
				required
				maxlength={500}
				autocomplete="off"
				error={errors.address}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'review' && active.template.pending}
	{@const t = active.template}
	<FormDialog
		bind:open={dialogs.review.open}
		size="lg"
		title={m.store_source_review_title({ id: t.id })}
		description={m.store_source_review_desc({ version: nextVersion(t.version) })}
		action={act('templateApply')}
		fields={{ id: t.id, revision: t.pending?.revision ?? '' }}
		submitLabel={m.store_source_review_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(
				m.store_source_applied({
					id: t.id,
					version: typeof d.version === 'string' ? d.version : ''
				})
			)}
	>
		{#if t.source?.error && t.pending}
			<Notice tone="warn" title={m.store_source_old_title()}>
				{m.store_source_old_desc({
					found: formatDateTime(t.pending.foundAt),
					error: t.source.error
				})}
			</Notice>
		{/if}
		<DiffView label={m.store_source_diff()} before={t.compose} after={t.pending?.compose ?? ''} />
		{#if t.rules?.added.length}
			<Muted>{m.store_source_fields_new({ keys: t.rules.added.join(', ') })}</Muted>
		{/if}
		{#if t.rules?.changed.length}
			<Muted>{m.store_source_fields_changed({ keys: t.rules.changed.join(', ') })}</Muted>
		{/if}
	</FormDialog>
{:else if active?.kind === 'remove'}
	{@const t = active.template}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.store_template_remove_title({ id: t.id })}
		description={m.store_template_remove_desc({ id: t.id })}
		action={act('templateRemove')}
		fields={{ id: t.id }}
		submitLabel={m.store_template_remove_submit()}
		onsuccess={() => toast.success(m.store_template_removed({ id: t.id }))}
	/>
{/if}
