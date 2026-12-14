<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { invalidateAll } from '$app/navigation';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { postAction } from '#lib/post-action.js';
	import type { SourceFlag } from '#lib/updates.js';
	import type { UpdatesData } from '#lib/server/update-view.js';
	import * as m from '#lib/paraglide/messages.js';

	let { data }: { data: UpdatesData } = $props();

	const source = $derived(data.source);
	let typedRepo = $state<string | null>(null);
	const repo = $derived(typedRepo ?? source.repo);
	let token = $state('');
	let saving = $state(false);
	let saved = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});
	let pending = $state<SourceFlag | null>(null);

	async function removeToken(): Promise<void> {
		const res = await postAction(actionUrl(page.url.search, 'updateTokenClear'), {});
		if (res.ok) {
			toast.success(m.selfupdate_token_removed());
			await invalidateAll();
		} else toast.error(res.error);
	}

	const toggles = $derived([
		{
			flag: 'includePrerelease' as const,
			label: m.selfupdate_prerelease_label(),
			description: m.selfupdate_prerelease_desc(),
			value: source.includePrerelease,
			on: m.selfupdate_prerelease_on(),
			off: m.selfupdate_prerelease_off()
		},
		{
			flag: 'autoCheck' as const,
			label: m.selfupdate_auto_label(),
			description: m.selfupdate_auto_desc(),
			value: source.autoCheck,
			on: m.selfupdate_auto_on(),
			off: m.selfupdate_auto_off()
		}
	]);

	async function toggle(t: (typeof toggles)[number], value: boolean): Promise<void> {
		pending = t.flag;
		const res = await postAction(actionUrl(page.url.search, 'updateFlag'), {
			flag: t.flag,
			value: String(value)
		});
		pending = null;
		if (res.ok) toast.success(value ? t.on : t.off);
		else toast.error(res.error);
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.selfupdate_source_title()}</h2></Card.Title>
		<Card.Description>{m.selfupdate_source_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex min-w-0 flex-col gap-4">
		<form
			method="POST"
			action={actionUrl(page.url.search, 'updateSource')}
			class="flex flex-col gap-4"
			use:enhance={() => {
				saving = true;
				saved = false;
				error = null;
				fieldErrors = {};
				return async ({ result, update }) => {
					saving = false;
					const out = result.type === 'success' ? result.data : undefined;
					if (out?.ok) {
						saved = true;
						typedRepo = null;
						token = '';
						await update({ reset: false });
					} else {
						error = typeof out?.error === 'string' ? out.error : m.files_error_invalid();
						fieldErrors = (out?.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<FormError message={error && !fieldErrors.repo ? error : undefined} />
			{#if saved}
				<Alert.Root role="status">
					<CircleCheckIcon />
					<Alert.Title>{m.selfupdate_source_saved()}</Alert.Title>
				</Alert.Root>
			{/if}
			<TextField
				id="update-repo"
				name="repo"
				label={m.selfupdate_repo_label()}
				help={m.selfupdate_repo_help()}
				error={fieldErrors.repo}
				bind:value={() => repo, (v) => (typedRepo = v)}
				required
			/>
			<SecretField
				id="update-token"
				name="token"
				label={m.selfupdate_token_label()}
				help={m.selfupdate_token_help()}
				error={fieldErrors.token}
				isSet={source.hasToken}
				bind:value={token}
			/>
			<div class="flex flex-wrap items-center gap-2">
				<LoadingButton type="submit" loading={saving}>
					{saving ? m.action_saving() : m.action_save()}
				</LoadingButton>
				{#if source.hasToken}
					<ConfirmButton
						label={m.selfupdate_token_remove()}
						title={m.selfupdate_token_remove_title()}
						description={m.selfupdate_token_remove_desc()}
						confirmLabel={m.selfupdate_token_remove_submit()}
						onconfirm={removeToken}
					/>
				{/if}
			</div>
		</form>
		<div class="divide-y border-t">
			{#each toggles as t (t.flag)}
				<SettingRow label={t.label} description={t.description}>
					{#snippet control()}
						<Switch
							bind:checked={() => t.value, (v) => void toggle(t, v)}
							disabled={pending !== null}
							aria-label={t.label}
						/>
					{/snippet}
				</SettingRow>
			{/each}
		</div>
	</Card.Content>
</Card.Root>
