<!-- Settings › General: the name of the panel, how it looks, dates and times. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import { CLOCKS, DATE_STYLES, formatInstant, SAMPLE_INSTANT } from '#lib/datetime.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import InstallCard from '#lib/components/pwa/InstallCard.svelte';
	import type { PageProps } from './$types';

	let { data, form }: Pick<PageProps, 'data' | 'form'> = $props();

	const nameSend = new PageSubmit();
	const nameForm = $derived(form?.kind === 'name' ? form : undefined);
	const nameValue = $derived(nameForm?.values?.appName ?? data.appName);
	const nameError = $derived(nameForm?.fieldErrors?.appName);
	const formError = $derived(nameForm?.fieldErrors?._form);

	// date/time display: the form keeps typed values on an error, otherwise shows the saved ones
	const dateTimeSend = new PageSubmit();
	const dtForm = $derived(form?.kind === 'datetime' ? form : undefined);
	const zoneValue = $derived(dtForm?.values?.zone ?? data.dateTime.zone);
	const styleValue = $derived(
		DATE_STYLES.find((s) => s === dtForm?.values?.dateStyle) ?? data.dateTime.dateStyle
	);
	const clockValue = $derived(
		CLOCKS.find((c) => c === dtForm?.values?.clock) ?? data.dateTime.clock
	);
	const zoneOpts = $derived(data.zones.map((z) => ({ value: z, label: z })));
	const styleLabels = {
		ymd: m.settings_datetime_style_ymd,
		dmy: m.settings_datetime_style_dmy,
		dmy_slash: m.settings_datetime_style_dmy_slash,
		mdy: m.settings_datetime_style_mdy
	} as const;
	const styleOpts = DATE_STYLES.map((s) => ({
		value: s,
		label: styleLabels[s]({
			example: formatInstant(SAMPLE_INSTANT, { zone: 'UTC', dateStyle: s, clock: '24' }).split(
				' '
			)[0]
		})
	}));
	const clockOpts = CLOCKS.map((c) => ({
		value: c,
		label: (c === '24' ? m.settings_datetime_clock_24 : m.settings_datetime_clock_12)({
			example: formatInstant(
				SAMPLE_INSTANT,
				{ zone: 'UTC', dateStyle: 'ymd', clock: c },
				{ timeOnly: true }
			)
		})
	}));
</script>

<CardGrid>
	<div class="flex min-w-0 flex-col gap-section">
		<SectionCard title={m.settings_general_title()} description={m.settings_general_description()}>
			<form
				method="POST"
				action="?tab=general&/saveName"
				class="flex flex-col gap-4"
				use:enhance={nameSend.enhance}
			>
				<FormError message={formError} />
				{#if nameForm?.saved}
					<Notice tone="ok" title={m.settings_app_name_saved()} />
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
					<LoadingButton type="submit" loading={nameSend.busy}>
						{nameSend.busy ? m.action_saving() : m.action_save()}
					</LoadingButton>
				</div>
			</form>
		</SectionCard>
		<SectionCard
			title={m.settings_appearance_title()}
			description={m.settings_appearance_description()}
			layout="rows"
		>
			<SettingRow label={m.theme_label()} description={m.settings_theme_description()}>
				{#snippet control()}<ThemeToggle />{/snippet}
			</SettingRow>
			<SettingRow label={m.locale_label()} description={m.settings_locale_description()}>
				{#snippet control()}<LocaleSwitch />{/snippet}
			</SettingRow>
		</SectionCard>
		<InstallCard />
	</div>
	<SectionCard title={m.settings_datetime_title()} description={m.settings_datetime_description()}>
		<form
			method="POST"
			action="?tab=general&/saveDateTime"
			class="flex flex-col gap-4"
			use:enhance={dateTimeSend.enhance}
		>
			<FormError message={dtForm?.fieldErrors?._form} />
			{#if dtForm?.saved}
				<Notice tone="ok" title={m.settings_datetime_saved()} />
			{/if}
			<ComboboxField
				id="dt-zone"
				name="zone"
				label={m.settings_datetime_zone()}
				help={m.settings_datetime_zone_help()}
				options={zoneOpts}
				placeholder={m.server_settings_timezone_search()}
				emptyText={m.server_settings_timezone_empty()}
				value={zoneValue}
				error={dtForm?.fieldErrors?.zone}
			/>
			<SelectField
				id="dt-style"
				name="dateStyle"
				label={m.settings_datetime_style()}
				options={styleOpts}
				value={styleValue}
			/>
			<SelectField
				id="dt-clock"
				name="clock"
				label={m.settings_datetime_clock()}
				options={clockOpts}
				value={clockValue}
			/>
			<div>
				<LoadingButton type="submit" loading={dateTimeSend.busy}>
					{dateTimeSend.busy ? m.action_saving() : m.action_save()}
				</LoadingButton>
			</div>
		</form>
	</SectionCard>
</CardGrid>
