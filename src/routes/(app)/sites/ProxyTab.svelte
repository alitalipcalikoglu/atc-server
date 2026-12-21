<script lang="ts">
	// The proxies in front of the server: whose word on the visitor's address the sites, their address
	// lists and the panel believe.
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let { proxies }: { proxies: { cloudflare: boolean; ranges: string[] } } = $props();

	const verbs = new RowActions();
	let confirming = $state(false);
	let editing = $state(false);
	let ranges = $state('');
	const on = $derived(proxies.cloudflare);
</script>

<SectionCard title={m.sites_proxy_title()} description={m.sites_proxy_desc()}>
	<div data-testid="proxy-cloudflare">
		<SwitchRow
			label={m.sites_proxy_cloudflare()}
			description={m.sites_proxy_cloudflare_desc()}
			checked={on}
			onchange={() => (confirming = true)}
		/>
	</div>
	<SettingRow
		label={m.sites_proxy_ranges()}
		description={proxies.ranges.length
			? m.sites_proxy_ranges_count({ count: proxies.ranges.length })
			: m.sites_proxy_ranges_none()}
	>
		{#snippet control()}
			<Button
				variant="secondary"
				class="tap"
				onclick={() => {
					ranges = proxies.ranges.join('\n');
					editing = true;
				}}
			>
				{m.siterules_edit()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

<ConfirmButton
	trigger={false}
	label={m.sites_proxy_cloudflare()}
	bind:open={confirming}
	title={on ? m.sites_proxy_off_title() : m.sites_proxy_on_title()}
	description={on ? m.sites_proxy_off_desc() : m.sites_proxy_on_desc()}
	confirmLabel={on ? m.sites_proxy_off_submit() : m.sites_proxy_on_submit()}
	onconfirm={() =>
		verbs.run('proxyCloudflare', { on: on ? '0' : '1' }, () =>
			on ? m.sites_proxy_off_done() : m.sites_proxy_on_done()
		)}
/>

<FormDialog
	bind:open={editing}
	title={m.sites_proxy_ranges()}
	description={m.sites_proxy_ranges_desc()}
	action={act('proxyRanges')}
	submitLabel={m.action_save()}
	onsuccess={() => toast.success(m.sites_proxy_ranges_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="proxy-ranges"
			name="ranges"
			label={m.siterules_allow_field()}
			help={m.sites_proxy_ranges_help()}
			error={errors.ranges}
			rows={6}
			mono
			bind:value={ranges}
		/>
	{/snippet}
</FormDialog>
