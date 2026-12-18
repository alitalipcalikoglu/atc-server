<script lang="ts">
	// Installing the panel as an app: the browser's own install dialog where it offers one, the
	// Safari steps on iPhone and iPad, the browser menu otherwise, and why HTTP is not enough.
	import SmartphoneIcon from '@lucide/svelte/icons/smartphone';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { pwa } from '#lib/pwa.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let busy = $state(false);
	async function install() {
		busy = true;
		try {
			await pwa.install();
		} finally {
			busy = false;
		}
	}
</script>

<SectionCard icon={SmartphoneIcon} title={m.pwa_title()} description={m.pwa_description()}>
	<div class="flex flex-col gap-3" data-testid="pwa-install">
		{#if !pwa.secure}
			<Notice tone="warn" title={m.pwa_https_title()} testid="pwa-https">
				{m.pwa_https_desc()}
			</Notice>
		{/if}
		<SettingRow
			label={m.pwa_install_label()}
			description={pwa.installed ? m.pwa_installed_desc() : m.pwa_install_desc()}
		>
			{#snippet badge()}
				{#if pwa.installed}<StatusBadge tone="ok" text={m.pwa_installed()} />{/if}
			{/snippet}
			{#snippet control()}
				{#if pwa.canInstall && !pwa.installed}
					<LoadingButton variant="secondary" class="tap" loading={busy} onclick={install}>
						{m.pwa_install_button()}
					</LoadingButton>
				{/if}
			{/snippet}
		</SettingRow>
		{#if !pwa.installed && !pwa.canInstall}
			{#if pwa.ios}
				<div class="flex flex-col gap-1 text-sm" data-testid="pwa-ios-steps">
					<span class="font-medium">{m.pwa_ios_title()}</span>
					<ol class="list-decimal ps-5">
						<li>{m.pwa_ios_step_share()}</li>
						<li>{m.pwa_ios_step_add()}</li>
					</ol>
				</div>
			{:else}
				<Muted>{m.pwa_browser_menu()}</Muted>
			{/if}
		{/if}
	</div>
</SectionCard>
