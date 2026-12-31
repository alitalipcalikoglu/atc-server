<script lang="ts">
	// The backup plan: what is taken, when, what stops meanwhile and how long it is kept.
	import BackupPlanSwitch from '#lib/components/backup/BackupPlanSwitch.svelte';
	import BackupTimeForm from '#lib/components/backup/BackupTimeForm.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import type { BackupData, PlanView } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import PauseCard from './PauseCard.svelte';
	import RetentionCard from './RetentionCard.svelte';
	import ScopeCard from './ScopeCard.svelte';

	let { data }: { data: BackupData } = $props();

	const plan = $derived(data.plan);

	const flags: {
		flag: 'includeData' | 'includeApps' | 'includeSites' | 'includeDatabases' | 'includeDocker';
		label: () => string;
		desc: () => string;
	}[] = [
		{ flag: 'includeData', label: m.backup_src_data, desc: m.backup_src_data_desc },
		{ flag: 'includeApps', label: m.backup_src_apps, desc: m.backup_src_apps_desc },
		{ flag: 'includeSites', label: m.backup_src_sites, desc: m.backup_src_sites_desc },
		{ flag: 'includeDatabases', label: m.backup_src_databases, desc: m.backup_src_databases_desc },
		{ flag: 'includeDocker', label: m.backup_src_docker, desc: m.backup_src_docker_desc }
	];
	const flagValue = (p: PlanView, f: (typeof flags)[number]['flag']): boolean => p[f];
</script>

<CardGrid>
	<SectionCard
		title={m.backup_schedule_title()}
		description={m.backup_schedule_desc()}
		layout="rows"
	>
		<BackupPlanSwitch enabled={plan.enabled} />
		{#each flags as f (f.flag)}
			<SwitchRow
				label={f.label()}
				description={f.desc()}
				checked={flagValue(plan, f.flag)}
				live={{
					action: 'planFlag',
					fields: (on) => ({ flag: f.flag, value: String(on) }),
					done: () => m.backup_source_saved({ name: f.label() })
				}}
			/>
		{/each}
	</SectionCard>

	<SectionCard title={m.backup_time_title()} description={m.backup_time_desc()}>
		<BackupTimeForm
			cron={plan.cron}
			checkCron={plan.checkCron}
			nextRuns={data.nextRuns}
			nextCheck={data.nextCheck}
		/>
	</SectionCard>

	<ScopeCard {data} />
	<PauseCard pause={data.pause} downtime={data.downtime} />
	<RetentionCard {plan} />
</CardGrid>
