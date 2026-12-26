<script lang="ts">
	// A change that can shut somebody out goes back unless it is kept (shared/undo.ts).
	import TimerResetIcon from '@lucide/svelte/icons/timer-reset';
	import Notice from '#lib/components/app/Notice.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { UNDO_MINUTES, type UndoArea } from '#lib/shared/undo-rules.js';

	let { area }: { area: UndoArea } = $props();
</script>

<Notice icon={TimerResetIcon} testid="undo-note">
	{m.security_undo_note({ minutes: UNDO_MINUTES[area] })}
</Notice>
