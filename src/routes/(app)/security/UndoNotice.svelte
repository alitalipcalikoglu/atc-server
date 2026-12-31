<script lang="ts">
	// A change on trial (shared/undo.ts): until when it waits and the two ways to end the wait. When
	// nothing waits, how the last trial ended if nobody kept the change.
	import { everyVisible } from '#lib/visible.js';
	import { invalidate } from '$app/navigation';
	import { untrack } from 'svelte';
	import TimerResetIcon from '@lucide/svelte/icons/timer-reset';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { formatDateTime, formatTime } from '#lib/format.js';
	import { REFRESH } from '#lib/refresh.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { UndoView } from '#lib/security.js';
	import type { UndoArea, UndoDone } from '#lib/shared/undo.js';
	import { warnOf } from '#lib/saved-toast.js';
	import { toast } from '#lib/toast.js';
	import * as m from '#lib/paraglide/messages.js';

	let { area, undo, undone }: { area: UndoArea; undo?: UndoView; undone?: UndoDone } = $props();

	const text = {
		ssh: {
			title: m.security_undo_ssh_title,
			desc: m.security_undo_ssh_desc,
			nowTitle: m.security_undo_now_ssh_title,
			nowDesc: m.security_undo_now_ssh_desc,
			undone: m.security_undone_ssh_title
		},
		firewall: {
			title: m.security_undo_firewall_title,
			desc: m.security_undo_firewall_desc,
			nowTitle: m.security_undo_now_firewall_title,
			nowDesc: m.security_undo_now_firewall_desc,
			undone: m.security_undone_firewall_title
		}
	};
	const words = $derived(text[area]);

	// The seconds left as the server counted them when the page was loaded, counted down here: the
	// clock of this device may be minutes off the server's.
	let passed = $state(0);
	$effect(() => {
		if (!undo) return;
		const from = performance.now();
		untrack(() => (passed = 0));
		return everyVisible(() => (passed = Math.floor((performance.now() - from) / 1000)), 1000);
	});
	const left = $derived(undo ? Math.max(0, undo.left - passed) : 0);
	const due = $derived(undo !== undefined && left === 0);

	// Time is up: the server puts the earlier settings back by itself, the page shows them a moment
	// later. Asked a few times, not for ever.
	const ASK_EVERY_MS = 5000;
	const ASK_TIMES = 12;
	$effect(() => {
		if (!due) return;
		let asked = 0;
		const again = setInterval(() => {
			if (++asked >= ASK_TIMES) clearInterval(again);
			void invalidate(REFRESH.security);
		}, ASK_EVERY_MS);
		return () => clearInterval(again);
	});

	const verbs = new RowActions();
	const keep = (): Promise<unknown> =>
		verbs.run('keepChange', { area }, (data) => {
			if (data.kept === true) return m.security_undo_kept();
			toast.warning(m.security_undo_gone());
		});
	const back = (): Promise<unknown> =>
		verbs.run('undoChange', { area }, (data) => {
			if (data.undone === true) return warnOf(data) ? undefined : m.security_undo_undone();
			toast.warning(m.security_undo_gone());
		});
</script>

{#if undo}
	<Notice tone="warn" icon={TimerResetIcon} title={words.title()} testid="undo-waiting">
		<p>{words.desc({ time: formatTime(undo.deadline) })}</p>
		<p class="font-medium" data-testid="undo-left">
			{due
				? m.security_undo_due()
				: m.security_undo_left({ minutes: Math.floor(left / 60), seconds: left % 60 })}
		</p>
		<div class="mt-2 flex flex-wrap items-center gap-2">
			<LoadingButton
				class="tap"
				loading={verbs.busy('keepChange')}
				disabled={verbs.busy()}
				onclick={keep}
				data-testid="undo-keep"
			>
				{m.security_undo_keep()}
			</LoadingButton>
			<ConfirmButton
				tone="default"
				label={m.security_undo_now()}
				title={words.nowTitle()}
				description={words.nowDesc()}
				confirmLabel={m.security_undo_now_submit()}
				onconfirm={back}
			/>
		</div>
	</Notice>
{:else if undone?.ok}
	<Notice title={words.undone()} testid="undo-undone">
		{m.security_undone_desc({ time: formatDateTime(undone.at) })}
	</Notice>
{:else if undone}
	<Notice tone="err" title={m.security_undo_failed_title()} testid="undo-failed">
		{m.security_undo_failed_desc({ time: formatDateTime(undone.at), error: undone.error ?? '' })}
	</Notice>
{/if}
