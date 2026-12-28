<script lang="ts">
	// The daily security patches: their switch, their time and whether they may restart the server.
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { act } from '#lib/action-url.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { formatDateTime } from '#lib/format.js';
	import { timeOptions } from '#lib/host-settings.js';
	import * as m from '#lib/paraglide/messages.js';
	import { Edited } from '#lib/edited.svelte.js';
	import type { SystemSettings } from '#lib/server/host/system-settings.js';

	let { auto }: { auto: SystemSettings['autoUpdates'] } = $props();

	// the form starts from the saved values and follows them after a save; a refresh of the page
	// in between leaves what was picked
	const time = new Edited(() => auto.time ?? '06:00');
	const reboot = new Edited(() => auto.autoReboot);
	const rebootTime = new Edited(() => auto.rebootTime ?? '04:00');
	const send = new FormSubmit({
		onok: () => {
			time.settle(time.value);
			reboot.settle(reboot.value);
			rebootTime.settle(rebootTime.value);
			toast.success(m.server_settings_patch_saved());
		}
	});
</script>

<SectionCard
	title={m.server_settings_auto_title()}
	description={m.server_settings_auto_card_desc()}
	layout="rows"
	data-testid="auto-updates"
>
	<SwitchRow
		id="server-auto-updates"
		label={m.server_settings_auto()}
		description={auto.installed ? m.server_settings_auto_desc() : m.server_settings_auto_missing()}
		checked={auto.enabled}
		disabled={!auto.installed}
		live={{
			action: 'autoUpdates',
			fields: (on) => ({ enabled: String(on) }),
			done: (on) => (on ? m.server_settings_auto_on() : m.server_settings_auto_off())
		}}
	/>
	{#if auto.installed}
		<SettingRow
			label={m.server_settings_auto_last()}
			description={m.server_settings_auto_last_desc()}
		>
			{#snippet control()}
				<span class="text-sm tabular-nums">
					{auto.lastRunAt ? formatDateTime(auto.lastRunAt) : m.server_settings_auto_never()}
				</span>
			{/snippet}
		</SettingRow>
		<SettingRow label={m.server_settings_auto_next()}>
			{#snippet control()}
				<span class="text-sm tabular-nums" data-testid="auto-next">
					{auto.nextRunAt ? formatDateTime(auto.nextRunAt) : m.server_settings_auto_not_planned()}
				</span>
			{/snippet}
		</SettingRow>
		<SettingRow
			label={m.server_settings_auto_reboot()}
			description={auto.autoReboot
				? m.server_settings_auto_reboot_self()
				: m.server_settings_auto_reboot_manual()}
		>
			{#snippet control()}
				<StatusBadge
					tone={auto.rebootRequired ? 'warn' : 'ok'}
					text={auto.rebootRequired
						? m.server_settings_auto_reboot_needed()
						: m.server_settings_auto_reboot_none()}
				/>
			{/snippet}
		</SettingRow>
		{#if auto.uncovered.length}
			<SettingRow
				label={m.server_settings_auto_uncovered()}
				description={m.server_settings_auto_uncovered_desc()}
			>
				{#snippet control()}
					<span class="text-sm break-words" data-testid="auto-uncovered">
						{auto.uncovered.join(', ')}
					</span>
				{/snippet}
			</SettingRow>
		{/if}
		<form
			method="POST"
			action={act('patchTime')}
			class="flex flex-col gap-4 pt-4"
			data-testid="patch-time-form"
			use:enhance={send.enhance}
		>
			<FormError message={send.error ?? undefined} />
			<SelectField
				id="patch-time"
				name="time"
				label={m.server_settings_patch_time()}
				help={auto.time === null
					? m.server_settings_patch_time_custom()
					: m.server_settings_patch_time_help()}
				options={timeOptions(auto.time)}
				bind:value={time.value}
			/>
			<SwitchRow
				id="patch-reboot"
				name="reboot"
				label={m.server_settings_patch_reboot()}
				description={m.server_settings_patch_reboot_desc()}
				bind:checked={reboot.value}
			/>
			{#if reboot.value}
				<SelectField
					id="patch-reboot-time"
					name="rebootTime"
					label={m.server_settings_patch_reboot_time()}
					help={m.server_settings_patch_reboot_time_help()}
					options={timeOptions(auto.rebootTime)}
					bind:value={rebootTime.value}
				/>
			{:else}
				<input type="hidden" name="rebootTime" value={rebootTime.value} />
			{/if}
			<div>
				<LoadingButton type="submit" class="tap" loading={send.busy}>
					{m.server_settings_patch_save()}
				</LoadingButton>
			</div>
		</form>
	{/if}
</SectionCard>
