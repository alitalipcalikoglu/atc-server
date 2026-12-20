<script lang="ts">
	// The security review of a compose file before it is installed or updated: what it asks of the
	// server, each with whether the agent refuses it or only lets the admin know.
	import Notice from '#lib/components/app/Notice.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { findingLabels } from '#lib/components/store/labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ComposeFinding } from '#lib/store.js';

	let { findings }: { findings: ComposeFinding[] } = $props();
	const blocked = $derived(findings.some((f) => f.blocked));
</script>

{#if findings.length > 0}
	<Notice
		tone={blocked ? 'err' : 'warn'}
		title={blocked ? m.store_review_blocked_title() : m.store_review_title()}
		testid="compose-review"
	>
		<p>{blocked ? m.store_review_blocked_desc() : m.store_review_desc()}</p>
		<ul class="mt-2 flex min-w-0 flex-col gap-2">
			{#each findings as f, i (i)}
				<li class="flex min-w-0 flex-wrap items-center gap-2" data-code={f.code}>
					<StatusBadge
						tone={f.blocked ? 'err' : 'warn'}
						text={f.blocked ? m.store_review_refused() : m.store_review_allowed()}
					/>
					<span class="min-w-0 break-words">
						{findingLabels[f.code]({ service: f.service, detail: f.detail })}
					</span>
				</li>
			{/each}
		</ul>
	</Notice>
{/if}
