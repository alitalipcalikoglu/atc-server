<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const TABS = ['general', 'appearance'] as const;
	type Tab = (typeof TABS)[number];

	const tab = $derived.by((): Tab => {
		const t = page.url.searchParams.get('tab');
		return TABS.find((x) => x === t) ?? 'general';
	});
	const tabLabels: Record<Tab, () => string> = {
		general: m.settings_tab_general,
		appearance: m.settings_tab_appearance
	};

	let saving = $state(false);
	const nameValue = $derived(form?.values?.appName ?? data.appName);
	const nameError = $derived(form?.fieldErrors?.appName);
	const formError = $derived(form?.fieldErrors?._form);

	function selectTab(value: string): void {
		const params = new SvelteURLSearchParams(page.url.search);
		params.set('tab', value);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${params.toString()}`, { reset: false });
	}
</script>

<PageTitle section="{m.nav_settings()} · {tabLabels[tab]()}" />

<PageHeader title={m.nav_settings()} />

<Tabs.Root value={tab} onValueChange={selectTab}>
	<Tabs.List>
		{#each TABS as t (t)}
			<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</Tabs.List>

	<Tabs.Content value="general">
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.settings_general_title()}</h2></Card.Title>
				<Card.Description>{m.settings_general_description()}</Card.Description>
			</Card.Header>
			<Card.Content>
				<form
					method="POST"
					action="?tab=general&/saveName"
					class="flex flex-col gap-4"
					use:enhance={() => {
						saving = true;
						return async ({ update }) => {
							await update({ reset: false });
							saving = false;
						};
					}}
				>
					<FormError message={formError} />
					{#if form?.saved}
						<Alert.Root role="status">
							<CircleCheckIcon />
							<Alert.Title>{m.settings_app_name_saved()}</Alert.Title>
						</Alert.Root>
					{/if}
					<TextField
						id="appName"
						name="appName"
						label={m.settings_app_name_label()}
						help={m.settings_app_name_help()}
						error={nameError}
						value={nameValue}
						required
					/>
					<div>
						<LoadingButton type="submit" loading={saving}>
							{saving ? m.action_saving() : m.action_save()}
						</LoadingButton>
					</div>
				</form>
			</Card.Content>
		</Card.Root>
	</Tabs.Content>

	<Tabs.Content value="appearance">
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.settings_appearance_title()}</h2></Card.Title>
				<Card.Description>{m.settings_appearance_description()}</Card.Description>
			</Card.Header>
			<Card.Content class="divide-y">
				<SettingRow label={m.theme_label()} description={m.settings_theme_description()}>
					{#snippet control()}<ThemeToggle />{/snippet}
				</SettingRow>
				<SettingRow label={m.locale_label()} description={m.settings_locale_description()}>
					{#snippet control()}<LocaleSwitch />{/snippet}
				</SettingRow>
			</Card.Content>
		</Card.Root>
	</Tabs.Content>
</Tabs.Root>
