<script lang="ts">
	import { enhance } from '$app/forms';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { routeAction } from '#lib/action-url.js';
	import type { UpdatesData } from '#lib/server/panel/update-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';

	let { data }: { data: UpdatesData } = $props();

	const source = $derived(data.source);
	let typedRepo = $state<string | null>(null);
	const repo = $derived(typedRepo ?? source.repo);
	let token = $state('');
	const send = new FormSubmit({
		onstart: () => (saved = false),
		onok: () => {
			saved = true;
			typedRepo = null;
			token = '';
		}
	});
	let saved = $state(false);

	const verbs = new RowActions();
	const removeToken = async (): Promise<void> => {
		await verbs.run(routeAction('/settings', 'updateTokenClear'), {}, () =>
			m.selfupdate_token_removed()
		);
	};

	const toggles = $derived([
		{
			flag: 'settled' as const,
			label: m.selfupdate_settled_label(),
			description: m.selfupdate_settled_desc(),
			value: source.settled,
			on: m.selfupdate_settled_on(),
			off: m.selfupdate_settled_off()
		},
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
</script>

<SectionCard
	title={m.selfupdate_source_title()}
	description={m.selfupdate_source_desc()}
	contentClass="flex min-w-0 flex-col gap-4"
>
	<form
		method="POST"
		action={routeAction('/settings', 'updateSource')}
		class="flex flex-col gap-4"
		use:enhance={send.enhance}
	>
		<FormError message={send.error && !send.fieldErrors.repo ? send.error : undefined} />
		{#if saved}
			<Notice tone="ok" title={m.selfupdate_source_saved()} />
		{/if}
		<TextField
			id="update-repo"
			name="repo"
			label={m.selfupdate_repo_label()}
			help={m.selfupdate_repo_help()}
			error={send.fieldErrors.repo}
			bind:value={() => repo, (v) => (typedRepo = v)}
			required
		/>
		<SecretField
			id="update-token"
			name="token"
			label={m.selfupdate_token_label()}
			help={m.selfupdate_token_help()}
			error={send.fieldErrors.token}
			isSet={source.hasToken}
			bind:value={token}
		/>
		<div class="flex flex-wrap items-center gap-2">
			<LoadingButton type="submit" loading={send.busy}>
				{send.busy ? m.action_saving() : m.action_save()}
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
			<SwitchRow
				label={t.label}
				description={t.description}
				checked={t.value}
				live={{
					action: routeAction('/settings', 'updateFlag'),
					fields: (on) => ({ flag: t.flag, value: String(on) }),
					done: (on) => (on ? t.on : t.off)
				}}
			/>
		{/each}
	</div>
</SectionCard>
