<!-- Settings › Security: the open sessions, the second step, the passkeys. -->
<script lang="ts">
	import NumberField from '#lib/components/app/NumberField.svelte';
	import { mayChange } from '#lib/may-change.js';
	import PasskeysCard from '#lib/components/account/PasskeysCard.svelte';
	import TwoFactorCards from '#lib/components/account/TwoFactorCards.svelte';
	import XIcon from '@lucide/svelte/icons/x';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import InlineSave from '#lib/components/app/InlineSave.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { SESSION_DAYS, SESSION_MAX } from '#lib/session-lifetime.js';
	import * as m from '#lib/paraglide/messages.js';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import type { Edited } from '#lib/edited.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import type { PageProps } from './$types';

	let {
		data,
		form,
		sessionMax,
		lifetime
	}: Pick<PageProps, 'data' | 'form'> & { sessionMax: Edited<string>; lifetime: Edited<string> } =
		$props();

	const sessionsForm = $derived(form?.kind === 'sessions' ? form : undefined);

	const lifetimeOptions = SESSION_DAYS.map((days) => ({
		value: String(days),
		label:
			days === 0
				? m.sessions_lifetime_never()
				: days === 120
					? m.sessions_lifetime_months({ count: 4 })
					: m.sessions_lifetime_days({ count: days })
	}));

	type Session = PageProps['data']['sessions'][number];
</script>

<!-- the card is as narrow as a phone on a small laptop: only the device is a column there -->
{#snippet deviceCell(s: Session)}
	<div class="flex flex-wrap items-center gap-2">
		<span>
			{s.device ?? m.sessions_device_unknown()}
		</span>
		{#if s.id === data.currentSessionId}
			<StatusBadge tone="info" text={m.sessions_current()} />
		{/if}
	</div>
	{#if s.ip}<Muted>{s.ip}</Muted>{/if}
	<Muted>{m.sessions_last_seen({ date: formatDateTime(s.lastSeenAt) })}</Muted>
{/snippet}

<CardGrid>
	<SectionCard
		title={m.settings_sessions_title()}
		description={m.settings_sessions_description({ count: data.sessionMax })}
		layout="stack"
	>
		{#snippet tools()}
			<RefreshButton scope="settings" />
			{#if data.sessions.length > 1}
				<ConfirmForm
					action="?tab=security&/revokeOthers"
					iconComponent={LogOutIcon}
					label={m.sessions_revoke_others()}
					title={m.sessions_revoke_others_title()}
					description={m.sessions_revoke_others_description({
						count: data.sessions.length - 1
					})}
					confirmLabel={m.sessions_revoke_confirm()}
				/>
			{/if}
		{/snippet}

		<FormError message={sessionsForm?.error} />
		{#if sessionsForm?.revoked !== undefined}
			<Notice tone="ok" title={m.sessions_revoked({ count: sessionsForm.revoked })} />
		{/if}
		<!-- these two hold for every account of the panel -->
		{#if mayChange()}
			<InlineSave
				action="sessionDays"
				fields={{ days: lifetime.value }}
				changed={lifetime.changed}
				onsaved={(f: Record<string, string>) => lifetime.settle(f.days)}
				submitLabel={m.sessions_lifetime_save()}
				done={() => m.sessions_lifetime_saved()}
			>
				<SelectField
					id="session-days"
					name="days"
					label={m.sessions_lifetime()}
					help={m.sessions_lifetime_help()}
					options={lifetimeOptions}
					bind:value={lifetime.value}
				/>
			</InlineSave>
			<InlineSave
				action="sessionMax"
				fields={{ count: sessionMax.value }}
				changed={sessionMax.changed}
				onsaved={(f: Record<string, string>) => sessionMax.settle(f.count)}
				submitLabel={m.sessions_max_save()}
				done={() => m.sessions_max_saved()}
			>
				<NumberField
					id="session-max"
					name="count"
					label={m.sessions_max()}
					help={m.sessions_max_help()}
					suffix={m.sessions_max_unit()}
					min={SESSION_MAX.min}
					max={SESSION_MAX.max}
					bind:value={sessionMax.value}
				/>
			</InlineSave>
		{/if}
		<RecordTable
			label={m.settings_sessions_title()}
			items={data.sessions}
			rowKey={(s: Session) => s.id}
			columns={[
				{ label: m.sessions_col_device(), main: true, wrap: true, cell: deviceCell },
				{
					label: m.sessions_col_created(),
					hideBelow: '2xl',
					text: (s: Session) => formatDateTime(s.createdAt)
				}
			]}
		>
			{#snippet actions(s: Session)}
				{#if s.id !== data.currentSessionId}
					<ConfirmForm
						action="?tab=security&/revokeSession"
						fields={{ id: s.id }}
						label={m.sessions_revoke()}
						title={m.sessions_revoke_title()}
						description={m.sessions_revoke_description({
							device: s.device ?? m.sessions_device_unknown(),
							ip: s.ip ?? '—'
						})}
						confirmLabel={m.sessions_revoke_confirm()}
					>
						{#snippet icon()}<XIcon />{/snippet}
					</ConfirmForm>
				{/if}
			{/snippet}
		</RecordTable>
	</SectionCard>
	<TwoFactorCards security={data.security} />
	<PasskeysCard passkeys={data.passkeys} host={data.passkeyHost} />
</CardGrid>
