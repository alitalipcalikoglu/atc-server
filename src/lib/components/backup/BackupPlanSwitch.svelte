<script lang="ts">
	// The "automatic backup" switch of Backups › Plan, also in the panel home's backup dialog.
	// It saves at once through the backups page's `planFlag` action.
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { routeAction } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';

	let { enabled }: { enabled: boolean } = $props();
</script>

<SwitchRow
	label={m.backup_schedule_switch()}
	description={m.backup_schedule_switch_desc()}
	checked={enabled}
	live={{
		action: routeAction('/backups', 'planFlag'),
		fields: (on) => ({ flag: 'enabled', value: String(on) }),
		done: (on) => (on ? m.backup_schedule_on() : m.backup_schedule_off())
	}}
/>
