<script lang="ts">
	// Server › VPN: WireGuard on the server (install, set up, on/off), its devices and the rules that open
	// a site, an app, the panel, SSH or a port only to VPN devices.
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import type { VpnView } from '#lib/vpn.js';
	import VpnServerCard from './VpnServerCard.svelte';
	import VpnDevices from './VpnDevices.svelte';
	import VpnRules from './VpnRules.svelte';
	import VpnSettingsDialog from './VpnSettingsDialog.svelte';

	let { vpn }: { vpn: VpnView } = $props();

	type Active = { kind: 'install' } | { kind: 'setup' } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let jobId = $state<string | null>(null);
</script>

{#if vpn.agentDown}
	<Notice tone="err" title={m.vpn_agent_down_title()}>{m.vpn_agent_down()}</Notice>
{:else if !vpn.settings && vpn.foreign}
	<Notice tone="warn" title={m.vpn_foreign_title()}>{m.vpn_error_foreign()}</Notice>
{:else if !vpn.settings && !vpn.installed}
	<SectionCard
		title={m.vpn_install_title()}
		icon={ShieldCheckIcon}
		description={m.vpn_install_desc()}
		layout="stack"
		data-testid="vpn-install"
	>
		<div>
			<Button class="tap" onclick={() => (active = { kind: 'install' })}>{m.vpn_install()}</Button>
		</div>
	</SectionCard>
{:else if !vpn.settings}
	<SectionCard
		title={m.vpn_setup_title()}
		icon={ShieldCheckIcon}
		description={m.vpn_setup_desc()}
		layout="stack"
		data-testid="vpn-setup"
	>
		<div>
			<Button class="tap" onclick={() => (active = { kind: 'setup' })}>{m.vpn_setup()}</Button>
		</div>
	</SectionCard>
{:else}
	<VpnServerCard {vpn} settings={vpn.settings} />
	<VpnDevices {vpn} />
	<VpnRules {vpn} />
{/if}

<JobDialog bind:jobId title={m.vpn_install_job()} />

{#if active?.kind === 'install'}
	<FormDialog
		bind:open={dialogs.install.open}
		title={m.vpn_install_confirm_title()}
		description={m.vpn_install_confirm_desc()}
		action={act('vpnInstall')}
		submitLabel={m.vpn_install_submit()}
		onjob={(id: string) => (jobId = id)}
	/>
{:else if active?.kind === 'setup'}
	<VpnSettingsDialog bind:open={dialogs.setup.open} setup {vpn} />
{/if}
