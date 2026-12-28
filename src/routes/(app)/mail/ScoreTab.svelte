<script lang="ts">
	// Mail › Delivery score: what other servers want to see before they trust the mail of this one, how
	// much of it is there, and what to do about each gap.
	import { enhance } from '$app/forms';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import GaugeIcon from '@lucide/svelte/icons/gauge';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import StepGuide from '#lib/components/app/StepGuide.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { act } from '#lib/action-url.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { formatDateTime } from '#lib/format.js';
	import {
		MAIL_LISTS,
		MAIL_REPORT_DAYS,
		type MailReportsView,
		type MailScoreId,
		type MailScoreState,
		type MailScoreView,
		type MailView
	} from '#lib/mail.js';
	import { mailTasks, type MailTask } from '#lib/mail-tasks.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';

	let {
		server,
		score,
		provider,
		reports
	}: {
		server: NonNullable<MailView['server']>;
		score: MailScoreView | null;
		/** The panel can write DNS records at a provider. */
		provider: boolean;
		reports: MailReportsView[];
	} = $props();
	const measure = new FormSubmit({ onok: (d) => toastSaved(d, m.mail_score_measured()) });

	type Check = MailScoreView['checks'][number];
	const names: Record<MailScoreId, () => string> = {
		address: m.mail_score_address,
		reverse: m.mail_score_reverse,
		port25: m.mail_score_port25,
		cert: m.mail_score_cert,
		lists: m.mail_score_lists,
		mx: m.mail_score_mx,
		spf: m.mail_score_spf,
		dkim: m.mail_score_dkim,
		dmarc: m.mail_score_dmarc,
		tls: m.mail_score_tls
	};
	const states: Record<MailScoreState, { tone: Tone; text: () => string }> = {
		ok: { tone: 'ok', text: m.mail_score_state_ok },
		part: { tone: 'warn', text: m.mail_score_state_part },
		bad: { tone: 'err', text: m.mail_score_state_bad },
		relay: { tone: 'info', text: m.mail_score_state_relay },
		unknown: { tone: 'muted', text: m.mail_score_state_unknown }
	};
	/** What the list of to-dos does not say: who answers for a check, or why nobody did. */
	const why = (c: Check): string => {
		if (c.state === 'relay') return m.mail_score_relay_why();
		if (c.id === 'lists' && c.state !== 'bad')
			return c.found.length ? m.mail_score_lists_unasked({ found: c.found.join(', ') }) : '';
		return c.state === 'unknown' ? m.mail_score_unknown_why() : '';
	};
	const tasks = $derived(score ? mailTasks(score, { hostname: server.hostname, provider }) : []);
	const tone = $derived(
		!score || score.score >= 90
			? 'text-success'
			: score.score >= 60
				? 'text-warning'
				: 'text-destructive'
	);
</script>

{#snippet reportCell(r: MailReportsView)}
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="font-medium wrap-anywhere">{r.domain}</span>
		{#if r.failed}
			<StatusBadge tone="warn" text={m.mail_reports_failed({ count: r.failed })} />
		{:else if r.passed}
			<StatusBadge tone="ok" text={m.mail_reports_all_passed()} />
		{/if}
	</div>
	{#if r.reports}
		<Muted as="span">
			{m.mail_reports_sum({
				passed: r.passed,
				total: r.passed + r.failed,
				orgs: r.orgs.join(', ')
			})}
		</Muted>
		<ul class="flex flex-col gap-0.5 text-sm">
			{#each r.senders as s (s.ip)}
				<li class="break-words">
					<span class="font-mono">{s.ip}</span>
					{#if s.own}({m.mail_reports_own()}){/if}
					<span class="text-muted-foreground">
						{m.mail_reports_sender({ passed: s.passed, failed: s.failed })}
					</span>
				</li>
			{/each}
		</ul>
	{:else}
		<Muted as="span">{m.mail_reports_none()}</Muted>
	{/if}
{/snippet}

{#snippet measureButton()}
	<form method="POST" action={act('score')} use:enhance={measure.enhance}>
		<LoadingButton type="submit" loading={measure.busy} disabled={!server.enabled}>
			{measure.busy ? m.mail_score_measuring() : m.mail_score_measure()}
		</LoadingButton>
	</form>
{/snippet}

{#snippet taskCell(t: MailTask)}
	<div class="flex min-w-0 flex-col gap-3 py-2">
		<div class="flex min-w-0 flex-wrap items-center gap-2">
			<h3 class="min-w-0 font-medium break-words">{t.title}</h3>
			<StatusBadge tone="info" icon={false} text={m.mail_task_gain({ points: t.gain })} />
		</div>
		<Muted>{t.why}</Muted>
		<div class="flex flex-col gap-0.5 text-sm break-words">
			<span>{m.mail_task_where({ place: t.place })}</span>
			{#if t.domains.length}
				<span>{m.mail_task_domains({ domains: t.domains.join(', ') })}</span>
			{/if}
		</div>
		<StepGuide guide={t.guide} />
	</div>
{/snippet}

{#snippet checkCell(c: Check)}
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="font-medium">{names[c.id]()}</span>
		<StatusBadge tone={states[c.state].tone} text={states[c.state].text()} />
	</div>
	<Muted as="span">{m.mail_score_points({ points: c.points, of: c.of })}</Muted>
	{#if why(c)}<div class="text-sm break-words">{why(c)}</div>{/if}
	{#if c.id === 'lists' && c.state !== 'bad' && c.found.length}
		<div class="flex flex-wrap gap-x-4 text-sm">
			{#each MAIL_LISTS.filter((l) => c.found.includes(l.name)) as l (l.name)}
				<a class="tap underline" href={l.url} target="_blank" rel="noreferrer">{l.name}</a>
			{/each}
		</div>
	{/if}
{/snippet}

<SectionCard
	title={m.mail_score_title()}
	description={m.mail_score_desc()}
	layout="stack"
	data-testid="mail-score"
>
	{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
	<FormError message={measure.error || undefined} />
	{#if score}
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="flex min-w-0 flex-col gap-1">
				<span class={['text-3xl font-semibold tabular-nums', tone]} data-score={score.score}>
					{m.mail_score_total({ score: score.score })}
				</span>
				<Muted>
					{score.v4
						? m.mail_score_at({ address: score.v4, date: formatDateTime(score.at) })
						: m.mail_score_at_no_address({ date: formatDateTime(score.at) })}
				</Muted>
			</div>
			{@render measureButton()}
		</div>
	{:else}
		<EmptyState
			icon={GaugeIcon}
			title={m.mail_score_none_title()}
			description={m.mail_score_none_desc()}
		/>
		<div class="flex justify-center">{@render measureButton()}</div>
	{/if}
	<Notice tone="info" title={m.mail_score_limits_title()}>{m.mail_score_limits()}</Notice>
</SectionCard>

{#if score}
	<SectionCard
		title={m.mail_task_title()}
		description={tasks.length ? m.mail_task_desc() : undefined}
		layout="stack"
		data-testid="mail-tasks"
	>
		{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
		{#if tasks.length}
			<p class="text-sm font-medium">
				{m.mail_task_count({
					count: tasks.length,
					points: tasks.reduce((sum, t) => sum + t.gain, 0)
				})}
			</p>
			<RecordTable
				label={m.mail_task_title()}
				testid="mail-task-rows"
				items={tasks}
				rowKey={(t: MailTask) => t.id}
				row={(t: MailTask) => ({ 'data-task': t.id })}
				columns={[{ label: m.mail_task_title(), main: true, wrap: true, cell: taskCell }]}
			/>
		{:else}
			<Notice tone="ok" title={m.mail_task_all_done()} />
		{/if}
	</SectionCard>

	<SectionCard title={m.mail_task_rest_title()} data-testid="mail-score-all">
		{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
		<RecordTable
			label={m.mail_task_rest_title()}
			testid="mail-score-checks"
			items={score.checks}
			rowKey={(c: Check) => c.id}
			row={(c: Check) => ({ 'data-check': c.id, 'data-state': c.state })}
			columns={[{ label: m.mail_score_check(), main: true, wrap: true, cell: checkCell }]}
		/>
	</SectionCard>

	<SectionCard
		title={m.mail_reports_title()}
		description={m.mail_reports_desc({ days: MAIL_REPORT_DAYS })}
		data-testid="mail-reports"
	>
		{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
		<RecordTable
			label={m.mail_reports_title()}
			testid="mail-reports-rows"
			items={reports}
			empty={{
				icon: FileTextIcon,
				title: m.mail_domains_empty_title(),
				description: m.mail_domains_empty_desc()
			}}
			rowKey={(r: MailReportsView) => r.domain}
			row={(r: MailReportsView) => ({ 'data-domain': r.domain })}
			columns={[{ label: m.mail_domain(), main: true, wrap: true, cell: reportCell }]}
		/>
	</SectionCard>
{/if}
