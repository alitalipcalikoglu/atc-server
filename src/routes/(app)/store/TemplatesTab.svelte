<script lang="ts">
	// Store › My templates: templates written in the panel. The editor checks `app.json` against the
	// template schema while typing and previews the install questions it would ask.
	import FileCodeIcon from '@lucide/svelte/icons/file-code';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import AddButton from '#lib/components/app/AddButton.svelte';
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
	import * as m from '#lib/paraglide/messages.js';
	import { TEMPLATE_STARTER, templateSchema, type OwnTemplateView } from '#lib/store.js';

	let { templates }: { templates: OwnTemplateView[] } = $props();

	type Active =
		| { kind: 'edit'; template: OwnTemplateView | null }
		| { kind: 'remove'; template: OwnTemplateView }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	let app = $state('');
	let compose = $state('');
	const edit = (t: OwnTemplateView | null): void => {
		app = t?.app ?? TEMPLATE_STARTER.app;
		compose = t?.compose ?? TEMPLATE_STARTER.compose;
		active = { kind: 'edit', template: t };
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
			<span class="font-mono text-sm break-all text-muted-foreground">{t.id}</span>
		</div>
	</div>
{/snippet}

<SectionCard title={m.store_templates_title()} description={m.store_templates_desc()}>
	{#snippet tools()}
		<AddButton
			label={m.store_template_add()}
			testid="store-template-add"
			onclick={() => edit(null)}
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
			{
				label: m.store_col_category(),
				hideBelow: 'md',
				text: (t: OwnTemplateView) => categoryLabels[t.category]()
			}
		]}
	>
		{#snippet actions(t: OwnTemplateView)}
			<RowMenu label={m.store_menu({ name: t.id })}>
				<RowMenuItem icon={PencilIcon} label={m.store_template_edit()} onselect={() => edit(t)} />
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
		description={m.store_template_edit_desc()}
		action={act('templateSave')}
		fields={{ previous: t?.id ?? '' }}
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
