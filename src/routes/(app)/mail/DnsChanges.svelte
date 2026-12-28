<script lang="ts">
	// The DNS records that are about to be made, changed or removed, before the owner agrees.
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import type { MailDnsChange } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';

	let { changes, label, testid }: { changes: MailDnsChange[]; label: string; testid: string } =
		$props();
	const actions: Record<MailDnsChange['action'], { tone: Tone; text: () => string }> = {
		create: { tone: 'ok', text: m.mail_dns_create },
		update: { tone: 'warn', text: m.mail_dns_update },
		remove: { tone: 'err', text: m.mail_dns_remove }
	};
</script>

{#snippet changeCell(c: MailDnsChange)}
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<StatusBadge tone={actions[c.action].tone} text={actions[c.action].text()} />
		<span class="font-mono text-sm wrap-anywhere">{c.type} {c.name}</span>
	</div>
	{#if c.from !== null}
		<span class="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">
			{m.mail_dns_now({ value: c.from })}
		</span>
	{/if}
	{#if c.to !== null}
		<span class="line-clamp-2 font-mono text-sm wrap-anywhere">{c.to}</span>
	{/if}
{/snippet}

<div class="max-h-[40vh] min-w-0 overflow-y-auto" data-testid={testid}>
	<RecordTable
		{label}
		headless
		pageSize={Infinity}
		items={changes}
		rowKey={(c: MailDnsChange) => `${c.action} ${c.type} ${c.name} ${c.from} ${c.to}`}
		columns={[{ label: m.mail_dns_record(), main: true, wrap: true, cell: changeCell }]}
	/>
</div>
