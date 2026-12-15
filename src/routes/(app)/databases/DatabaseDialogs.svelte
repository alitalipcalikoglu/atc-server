<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Select from '#lib/components/ui/select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import {
		ENGINE_IDS,
		ENGINES,
		type ActiveDatabase,
		type ConnectionInfo,
		type Engine
	} from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import ConnectionPanel from './ConnectionPanel.svelte';
	import ImageSearchField from '#lib/components/app/ImageSearchField.svelte';

	let { active = $bindable(null) }: { active: ActiveDatabase } = $props();

	const shown = (kind: NonNullable<ActiveDatabase>['kind']) => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		create: shown('create'),
		restart: shown('restart'),
		stop: shown('stop'),
		start: shown('start'),
		delete: shown('delete')
	};
	const act = (name: string): string => actionUrl(page.url.search, name);
	const to = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	// ---- create form ----
	let name = $state('');
	let engine = $state<Engine>('postgres');
	let image = $state('');
	let expose = $state(true);
	let dbName = $state('');
	let dbUser = $state('');
	$effect(() => {
		if (active?.kind !== 'create') return;
		untrack(() => {
			name = '';
			engine = 'postgres';
			image = '';
			expose = true;
			dbName = '';
			dbUser = '';
		});
	});

	// ---- after creation: provision job, then the credentials once ----
	type Created = { id: string; info: ConnectionInfo };
	let jobId = $state<string | null>(null);
	let created = $state<Created | null>(null);
	let creds = $state(false);
	let wasRunning = false;
	$effect(() => {
		const running = jobId !== null;
		if (wasRunning && !running && created) creds = true;
		wasRunning = running;
	});
	function closeCreds(open: boolean): void {
		creds = open;
		if (!open && created) {
			const id = created.id;
			created = null;
			void goto(to(`/databases/${id}`));
		}
	}
</script>

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.db_create_title()}
		description={m.db_create_desc()}
		action={act('create')}
		submitLabel={m.db_create_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			created = { id: String(data.id), info: data.info as ConnectionInfo };
			jobId = String(data.jobId);
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="db-create-name"
				name="name"
				label={m.db_field_name()}
				error={errors.name}
				bind:value={name}
				required
			/>
			<div class="flex min-w-0 flex-col gap-1.5">
				<Label for="db-create-engine">{m.db_field_engine()}</Label>
				<input type="hidden" name="engine" value={engine} />
				<Select.Root type="single" bind:value={() => engine, (v) => (engine = v)}>
					<Select.Trigger id="db-create-engine" class="tap w-full">
						{ENGINES[engine].label}
					</Select.Trigger>
					<Select.Content>
						{#each ENGINE_IDS as id (id)}
							<Select.Item value={id} label={ENGINES[id].label} />
						{/each}
					</Select.Content>
				</Select.Root>
				{#if errors.engine}
					<p class="text-sm text-destructive">{errors.engine}</p>
				{/if}
			</div>
			<ImageSearchField
				id="db-create-image"
				name="image"
				label={m.db_field_image()}
				help={m.db_field_image_help({ image: ENGINES[engine].image })}
				error={errors.image}
				bind:value={image}
				fallback={ENGINES[engine].image.split(':')[0]}
			/>
			{#if ENGINES[engine].hasUsers}
				<TextField
					id="db-create-dbname"
					name="dbName"
					label={m.db_field_dbname()}
					help={m.db_field_ident_help()}
					error={errors.dbName}
					bind:value={dbName}
				/>
				<TextField
					id="db-create-dbuser"
					name="dbUser"
					label={m.db_field_dbuser()}
					help={m.db_field_ident_help()}
					error={errors.dbUser}
					bind:value={dbUser}
				/>
			{/if}
			<div class="flex min-w-0 items-start justify-between gap-4">
				<div class="min-w-0">
					<Label for="db-create-expose">{m.db_field_expose()}</Label>
					<p class="text-sm text-muted-foreground">{m.db_field_expose_help()}</p>
				</div>
				<input type="hidden" name="expose" value={String(expose)} />
				<Switch id="db-create-expose" bind:checked={expose} />
			</div>
		{/snippet}
	</FormDialog>
{:else if active && (active.kind === 'restart' || active.kind === 'start')}
	{@const d = active.database}
	{@const kind = active.kind}
	<FormDialog
		bind:open={dialogs[kind].open}
		title={kind === 'restart'
			? m.db_restart_title({ name: d.name })
			: m.db_start_title({ name: d.name })}
		description={kind === 'restart' ? m.db_restart_desc() : m.db_start_desc()}
		action={act('control')}
		fields={{ id: d.id, action: kind }}
		submitLabel={kind === 'restart' ? m.db_restart_submit() : m.db_start_submit()}
		onsuccess={() =>
			toast.success(
				kind === 'restart' ? m.db_restart_done({ name: d.name }) : m.db_start_done({ name: d.name })
			)}
	/>
{:else if active?.kind === 'stop'}
	{@const d = active.database}
	<FormDialog
		bind:open={dialogs.stop.open}
		danger
		title={m.db_stop_title({ name: d.name })}
		description={m.db_stop_desc()}
		action={act('control')}
		fields={{ id: d.id, action: 'stop' }}
		submitLabel={m.db_stop_submit()}
		onsuccess={() => toast.success(m.db_stop_done({ name: d.name }))}
	/>
{:else if active?.kind === 'delete'}
	{@const d = active.database}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.db_delete_title({ name: d.name })}
		description={m.db_delete_desc({ container: d.containerName })}
		action={act('delete')}
		fields={{ id: d.id }}
		submitLabel={m.db_delete_submit()}
		onsuccess={() => {
			toast.success(m.db_delete_done({ name: d.name }));
			void goto(to('/databases'));
		}}
	/>
{/if}

<JobDialog bind:jobId title={m.db_job_provision()} />

<Dialog.Root bind:open={() => creds, closeCreds}>
	<Dialog.Content
		class="max-h-[calc(100dvh-2rem)] overflow-y-auto"
		data-testid="credentials-dialog"
	>
		<Dialog.Header>
			<Dialog.Title>{m.db_creds_title()}</Dialog.Title>
			<Dialog.Description>{m.db_creds_desc()}</Dialog.Description>
		</Dialog.Header>
		{#if created}
			<ConnectionPanel info={created.info} revealed toggle={false} />
		{/if}
		<div class="flex justify-end">
			<Button class="tap" onclick={() => closeCreds(false)}>{m.db_creds_done()}</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>
