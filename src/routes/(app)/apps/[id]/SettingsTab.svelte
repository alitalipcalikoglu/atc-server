<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { emptyAppValues, type AppValues } from '#lib/apps.js';
	import type { ActionOutcome } from '#lib/services.js';
	import * as m from '#lib/paraglide/messages.js';
	import AppFields from '../AppFields.svelte';

	let {
		app,
		settings,
		runtimes
	}: {
		app: { id: string; name: string; user: string; dir: string };
		settings: Omit<AppValues, 'sourceKind' | 'url' | 'branch'>;
		runtimes: readonly string[];
	} = $props();

	let values = $state<AppValues>(untrack(() => ({ ...emptyAppValues(), ...settings })));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});

	const act = (name: string): string => actionUrl(page.url.search, name);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_settings_title()}</h2></Card.Title>
		<Card.Description>{m.apps_settings_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			action={act('update')}
			class="flex min-w-0 flex-col gap-4"
			use:enhance={() => {
				saving = true;
				error = null;
				fieldErrors = {};
				return async ({ result, update }) => {
					saving = false;
					const data = result.type === 'success' ? result.data : undefined;
					if (data?.ok) {
						await update({ reset: false });
						toast.success(m.apps_settings_saved({ name: values.name }));
					} else if (data) {
						error = typeof data.error === 'string' ? data.error : m.apps_error_invalid();
						fieldErrors = (data.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<FormError message={error ?? undefined} />
			<AppFields bind:values {runtimes} errors={fieldErrors} idPrefix="app-settings" mode="edit" />
			<div>
				<LoadingButton type="submit" class="tap" loading={saving}>
					{saving ? m.action_saving() : m.action_save()}
				</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_danger_title()}</h2></Card.Title>
		<Card.Description>{m.apps_danger_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<ConfirmForm
			action={act('delete')}
			fields={{ id: app.id }}
			label={m.apps_delete()}
			title={m.apps_delete_title({ name: app.name })}
			description={m.apps_delete_desc({ user: app.user, dir: app.dir })}
			confirmLabel={m.apps_delete_submit()}
			onresult={(r: ActionOutcome) => {
				if (r.type === 'success' && r.data?.ok === false)
					toast.error(typeof r.data.error === 'string' ? r.data.error : m.apps_error_invalid());
			}}
		/>
	</Card.Content>
</Card.Root>
