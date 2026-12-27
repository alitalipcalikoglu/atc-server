<script lang="ts">
	import ReleaseNotes from '#lib/components/app/ReleaseNotes.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import RunningWork from './RunningWork.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatDateTimeSeconds } from '#lib/format.js';
	import { checkErrorText } from '#lib/update-labels.js';
	import { formatVersion, keptPrevious } from '#lib/updates.js';
	import type { UpdatesData } from '#lib/server/panel/update-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let {
		data,
		onrun
	}: {
		data: UpdatesData;
		/** A run was started: the page opens the progress dialog for it. */
		onrun: (id: string) => void;
	} = $props();

	const latest = $derived(data.check.available ? data.check.latest : null);
	const last = $derived(data.last);
	const running = $derived(last?.status === 'running');
	const upToDate = $derived(!latest && !!data.check.checkedAt && !data.check.error);

	let checking = $state(false);
	let checkError = $state<string | null>(null);
	let confirmOpen = $state(false);
	let dismissing = $state(false);
	let waitJob = $state<string | null>(null);

	const items = $derived([
		{ label: m.selfupdate_current(), value: formatVersion(data.current) },
		{
			label: m.selfupdate_checked_at(),
			value: data.check.checkedAt
				? formatDateTimeSeconds(data.check.checkedAt)
				: m.selfupdate_never_checked()
		}
	]);
	const shownError = $derived(
		checkError ?? (data.check.error ? checkErrorText(data.check.error) : null)
	);

	const verbs = new RowActions();
	async function check(): Promise<void> {
		checkError = null;
		const res = await verbs.run(
			routeAction('/settings', 'updateCheck'),
			{},
			(data) => {
				const version = typeof data.version === 'string' ? formatVersion(data.version) : '';
				if (data.available) return m.selfupdate_check_found({ version });
				return data.found ? m.selfupdate_check_current() : m.selfupdate_check_none();
			},
			{ failed: (error) => (checkError = error) }
		);
		// the failed check is still a check: its time and server-side error land in the card
		if (!res.ok) await invalidateAll();
	}
	const dismiss = () => verbs.run(routeAction('/settings', 'updateClear'), {}, () => undefined);
	const lastText = $derived.by((): string => {
		if (!last) return '';
		const version = formatVersion(last.version);
		switch (last.status) {
			case 'done':
				return m.selfupdate_last_done({ version });
			case 'failed':
				return m.selfupdate_last_failed({ version });
			case 'rolled_back':
				return m.selfupdate_last_rolled_back({ version });
			default:
				return m.selfupdate_last_unknown();
		}
	});
</script>

<SectionCard
	title={m.selfupdate_status_title()}
	description={m.selfupdate_status_desc()}
	layout="stack"
>
	{#snippet badges()}{#if upToDate}<StatusBadge
				tone="ok"
				text={m.selfupdate_up_to_date()}
			/>{/if}{/snippet}

	{#if last && last.status !== 'running'}
		<Notice tone={keptPrevious(last.status) ? 'err' : 'ok'} title={lastText} testid="update-last">
			{#if last.error}<span class="block">{last.error}</span>{/if}
			<LoadingButton variant="secondary" class="tap mt-2" loading={dismissing} onclick={dismiss}>
				{m.selfupdate_dismiss()}
			</LoadingButton>
		</Notice>
	{/if}
	{#if last && running}
		<!-- the progress dialog can be closed while the run goes on; this brings it back -->
		<Notice
			tone="info"
			title={m.selfupdate_running_title({ version: formatVersion(last.version) })}
			testid="update-running"
		>
			<Button variant="secondary" class="tap mt-2" onclick={() => onrun(last.id)}>
				{m.selfupdate_show_progress()}
			</Button>
		</Notice>
	{/if}
	<KeyValue {items} />
	<FormError message={shownError ?? undefined} title={m.selfupdate_check_failed()} />
	{#if latest}
		<Notice
			tone="warn"
			title={m.selfupdate_available_title({ version: formatVersion(latest.version) })}
			testid="update-available"
		>
			<span class="block">
				{m.selfupdate_published({
					name: latest.name,
					date: formatDateTime(latest.publishedAt)
				})}
				{#if latest.prerelease}· {m.selfupdate_prerelease()}{/if}
			</span>
			<div class="mt-2">
				<ReleaseNotes notes={latest.notes} testid="update-notes" />
			</div>
			{#if latest.htmlUrl}
				<Button
					href={latest.htmlUrl}
					target="_blank"
					rel="noopener noreferrer"
					variant="link"
					class="tap mt-1 px-0"
				>
					{m.selfupdate_github_link()}
				</Button>
			{/if}
		</Notice>
	{/if}
	<div class="flex flex-wrap gap-2">
		{#if latest}
			<Button class="tap" disabled={running} onclick={() => (confirmOpen = true)}>
				{m.selfupdate_start()}
			</Button>
		{/if}
		<LoadingButton
			variant="secondary"
			class="tap"
			loading={checking}
			disabled={running}
			onclick={check}
		>
			{checking ? m.selfupdate_checking() : m.selfupdate_check()}
		</LoadingButton>
	</div>
</SectionCard>

{#if latest}
	{@const version = formatVersion(latest.version)}
	<FormDialog
		bind:open={confirmOpen}
		title={m.selfupdate_start_title({ version })}
		description={m.selfupdate_start_desc()}
		action={routeAction('/settings', 'updateStart')}
		fields={{ tag: latest.tag }}
		submitLabel={m.selfupdate_start_submit()}
		onsuccess={(d: Record<string, unknown>) => {
			if (typeof d.updateId === 'string') onrun(d.updateId);
		}}
		onjob={(id: string) => (waitJob = id)}
	>
		<RunningWork id="update-wait" />
	</FormDialog>
{/if}
<JobDialog bind:jobId={waitJob} title={m.jobkind_panel_update_wait()} />
