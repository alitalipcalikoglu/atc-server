<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import InfoIcon from '@lucide/svelte/icons/info';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		text,
		canRestart,
		onrestart
	}: { text: string; canRestart: boolean; onrestart: () => void } = $props();

	let value = $state(untrack(() => text));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let saved = $state(false);

	const act = (name: string): string => actionUrl(page.url.search, name);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_env_title()}</h2></Card.Title>
		<Card.Description>{m.apps_env_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			action={act('env')}
			class="flex min-w-0 flex-col gap-4"
			use:enhance={() => {
				saving = true;
				error = null;
				saved = false;
				return async ({ result, update }) => {
					saving = false;
					const data = result.type === 'success' ? result.data : undefined;
					if (data?.ok) {
						await update({ reset: false });
						saved = true;
						toast.success(m.apps_env_saved());
					} else error = typeof data?.error === 'string' ? data.error : m.apps_error_invalid();
				};
			}}
		>
			<FormError message={error ?? undefined} />
			<div class="flex min-w-0 flex-col gap-1.5">
				<Label for="app-env">{m.apps_env_label()}</Label>
				<Textarea
					id="app-env"
					name="env"
					rows={12}
					spellcheck={false}
					autocapitalize="off"
					class="font-mono"
					aria-invalid={error ? true : undefined}
					bind:value
				/>
				<p class="text-sm text-muted-foreground">{m.apps_env_help()}</p>
			</div>
			{#if saved}
				<Alert.Root role="status">
					<InfoIcon />
					<Alert.Description>{m.apps_env_pending()}</Alert.Description>
				</Alert.Root>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				<LoadingButton type="submit" class="tap" loading={saving}>
					{saving ? m.action_saving() : m.action_save()}
				</LoadingButton>
				{#if saved && canRestart}
					<Button type="button" variant="secondary" class="tap" onclick={onrestart}>
						{m.apps_env_restart()}
					</Button>
				{/if}
			</div>
		</form>
	</Card.Content>
</Card.Root>
