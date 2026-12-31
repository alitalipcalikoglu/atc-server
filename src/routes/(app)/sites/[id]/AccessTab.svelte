<script lang="ts">
	// "Access and redirects" of a site: www/bare redirect, own redirects, response headers,
	// password protection, an address allowlist and a maintenance page. Each change goes to Caddy at once.
	import MaintenanceCard from './MaintenanceCard.svelte';
	import RedirectsCard from './RedirectsCard.svelte';
	import VisitorsCard from './VisitorsCard.svelte';
	import { toast } from '#lib/toast.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import VpnAccessCard from '#lib/components/vpn/VpnAccessCard.svelte';
	import SiteDnsCard from '#lib/components/dns/SiteDnsCard.svelte';
	import type { VpnAccessView } from '#lib/vpn.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import { act } from '#lib/action-url.js';
	import type { SiteRulesView } from '#lib/site-rules.js';
	import type { SiteView } from '#lib/sites.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		site,
		rules,
		vpn,
		apps
	}: {
		site: SiteView;
		rules: SiteRulesView;
		vpn: VpnAccessView | null;
		/** Ids of the apps a path can lead to. */
		apps: readonly string[];
	} = $props();
</script>

{#if rules.unreadable}
	<!-- nothing of the rules can be shown or changed: the one way on is to begin again -->
	<Notice tone="err" title={m.siterules_unreadable_title()} testid="rules-unreadable">
		<p>{m.siterules_unreadable_desc()}</p>
	</Notice>
	<SectionCard title={m.siterules_reset_card_title()} description={m.siterules_reset_card_desc()}>
		<SettingRow label={m.siterules_reset_label()} description={m.siterules_reset_row_desc()}>
			{#snippet control()}
				<ConfirmForm
					action={act('rulesReset')}
					label={m.siterules_reset()}
					title={m.siterules_reset_title()}
					description={m.siterules_reset_desc({ domains: site.domains.join(', ') })}
					confirmLabel={m.siterules_reset_submit()}
					done={() => m.siterules_reset_done()}
					failed={(error: string) => toast.error(error)}
				/>
			{/snippet}
		</SettingRow>
	</SectionCard>
{:else}
	<CardGrid cols={3}>
		<RedirectsCard {site} {rules} {apps} />
		<VisitorsCard {site} {rules} />
		<MaintenanceCard {site} {rules} />
	</CardGrid>
{/if}

<!-- who reaches the site over the VPN, beside the names that point to it -->
<CardGrid>
	{#if vpn}
		<VpnAccessCard access={vpn} />
	{/if}
	<SiteDnsCard refreshScope="site" siteId={site.id} domains={site.domains} />
</CardGrid>
