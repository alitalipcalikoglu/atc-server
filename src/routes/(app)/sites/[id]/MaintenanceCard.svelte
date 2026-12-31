<script lang="ts">
	// The site closed for work: the switch, and what its visitors read meanwhile.
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { act } from '#lib/action-url.js';
	import type { SiteRulesView } from '#lib/site-rules.js';
	import type { SiteView } from '#lib/sites.js';
	import * as m from '#lib/paraglide/messages.js';
	import RuleTextDialog from './RuleTextDialog.svelte';

	let { site, rules }: { site: SiteView; rules: SiteRulesView } = $props();

	let dialog = $state<'message' | 'maintenance' | null>(null);
	const short = (text: string): string => {
		const line = text.split('\n')[0].trim();
		return line.length > 120 ? `${line.slice(0, 120)}…` : line;
	};
</script>

<SectionCard title={m.siterules_maintenance_title()} description={m.siterules_maintenance_desc()}>
	<div data-testid="site-maintenance">
		<SwitchRow
			label={m.siterules_maintenance_switch()}
			description={m.siterules_maintenance_switch_desc()}
			checked={rules.maintenance.on}
			onchange={() => (dialog = 'maintenance')}
		/>
	</div>
	<SettingRow
		label={m.siterules_message_label()}
		description={rules.maintenance.message
			? short(rules.maintenance.message)
			: m.siterules_message_default()}
	>
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={() => (dialog = 'message')}>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

<RuleTextDialog
	bind:open={() => dialog === 'message', (v) => (dialog = v ? 'message' : null)}
	title={m.siterules_message_label()}
	description={m.siterules_message_dialog_desc()}
	action="rulesMaintenanceText"
	name="message"
	label={m.siterules_message_label()}
	help={m.siterules_message_help()}
	saved={rules.maintenance.message}
	done={m.siterules_message_saved()}
	mono={false}
/>

<FormDialog
	bind:open={() => dialog === 'maintenance', (v) => (dialog = v ? 'maintenance' : null)}
	title={rules.maintenance.on
		? m.siterules_maintenance_off_title()
		: m.siterules_maintenance_on_title()}
	description={rules.maintenance.on
		? m.siterules_maintenance_off_desc({ domains: site.domains.join(', ') })
		: m.siterules_maintenance_on_desc({ domains: site.domains.join(', ') })}
	action={act('rulesMaintenance')}
	fields={{ on: rules.maintenance.on ? '0' : '1' }}
	submitLabel={rules.maintenance.on
		? m.siterules_maintenance_off_submit()
		: m.siterules_maintenance_on_submit()}
	danger={!rules.maintenance.on}
	onsuccess={() => {
		const text = rules.maintenance.on
			? m.siterules_maintenance_off_done()
			: m.siterules_maintenance_on_done();
		dialog = null;
		toast.success(text);
	}}
/>
