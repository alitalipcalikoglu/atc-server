<script lang="ts">
	// Settings › DNS: the provider token (write-only, checked before it is stored), the zones it
	// sees, a new check and removing it. Everything needed to make the token is written out here.
	import { enhance } from '$app/forms';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { DnsSettings } from '#lib/server/dns/types.js';
	import * as m from '#lib/paraglide/messages.js';

	let { dns }: { dns: DnsSettings | null } = $props();

	let token = $state('');
	let saved = $state(false);
	const send = new FormSubmit({
		onstart: () => (saved = false),
		onok: () => {
			saved = true;
			token = '';
		}
	});
	const verbs = new RowActions();
	const check = () =>
		verbs.run(routeAction('/settings', 'dnsCheck'), {}, (data) =>
			m.dns_checked({ count: Array.isArray(data.zones) ? data.zones.length : 0 })
		);
	const remove = async (): Promise<void> => {
		await verbs.run(routeAction('/settings', 'dnsRemove'), {}, () => m.dns_removed());
	};
</script>

<SectionCard
	title={m.dns_title()}
	description={m.dns_desc()}
	contentClass="flex min-w-0 flex-col gap-4"
	data-testid="dns-provider"
>
	<div class="flex min-w-0 flex-col gap-1 text-sm">
		<p class="font-medium">{m.dns_howto_title()}</p>
		<ol class="list-decimal space-y-1 pl-5 text-muted-foreground">
			<li>{m.dns_howto_1()}</li>
			<li>{m.dns_howto_2()}</li>
			<li>{m.dns_howto_3()}</li>
		</ol>
	</div>
	{#if dns}
		<div class="flex min-w-0 flex-col gap-2" data-testid="dns-zones">
			<div class="flex flex-wrap items-center gap-2 text-sm">
				<StatusBadge tone="ok" text={m.dns_connected({ count: dns.zones.length })} />
				<Muted as="span">{m.dns_checked_at({ time: formatDateTime(dns.checkedAt) })}</Muted>
			</div>
			<div class="flex flex-wrap gap-1.5">
				{#each dns.zones as zone (zone)}
					<StatusBadge tone="info" icon={false} text={zone} />
				{/each}
			</div>
		</div>
	{/if}
	<form
		method="POST"
		action={routeAction('/settings', 'dnsSave')}
		class="flex flex-col gap-4"
		use:enhance={send.enhance}
	>
		<FormError message={send.error && !send.fieldErrors.token ? send.error : undefined} />
		{#if saved}
			<Notice tone="ok" title={m.dns_saved()} />
		{/if}
		<SecretField
			id="dns-token"
			name="token"
			label={m.dns_token()}
			help={m.dns_token_help()}
			error={send.fieldErrors.token}
			isSet={dns !== null}
			bind:value={token}
		/>
		<div class="flex flex-wrap items-center gap-2">
			<LoadingButton type="submit" loading={send.busy}>
				{send.busy ? m.dns_saving() : m.dns_save()}
			</LoadingButton>
			{#if dns}
				<LoadingButton variant="secondary" loading={verbs.busy()} onclick={() => void check()}>
					{verbs.busy() ? m.dns_checking() : m.dns_check()}
				</LoadingButton>
				<ConfirmButton
					label={m.dns_remove()}
					title={m.dns_remove_title()}
					description={m.dns_remove_desc()}
					confirmLabel={m.dns_remove_submit()}
					onconfirm={remove}
				/>
			{/if}
		</div>
	</form>
</SectionCard>
