<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RedirectFields from '#lib/components/app/RedirectFields.svelte';
	import { invalidateAll } from '$app/navigation';
	import { canonicalHost, type Canonical } from '#lib/site-rules.js';

	/** Time for the panel to restart (and Caddy to obtain a certificate) before the redirect. */
	const COUNTDOWN_SECONDS = 5;

	let {
		panel
	}: {
		panel: { domain: string; tls: boolean; https: boolean; canonical: Canonical; origin: string };
	} = $props();

	let domain = $state(untrack(() => panel.domain));
	let tls = $state(untrack(() => panel.tls));
	let https = $state(untrack(() => panel.https));
	let canonical = $state(untrack(() => panel.canonical));
	// the address the panel would answer at: www in front or taken away by the choice
	const host = $derived(canonicalHost(domain.trim().toLowerCase(), canonical));
	/** Only the redirects change: Caddy is reloaded, the panel keeps running at its address. */
	const onlyRedirects = $derived(host === panel.domain && tls === panel.tls);
	const send = new FormSubmit({
		refresh: 'never',
		onok: (data) => {
			if (data.changed) restart = { origin: String(data.origin), seconds: COUNTDOWN_SECONDS };
			else if (data.saved) {
				toast.success(m.sites_panel_routing_saved());
				void invalidateAll();
			} else toast.info(m.sites_panel_unchanged());
		}
	});
	let confirming = $state(false);
	let restart = $state<{ origin: string; seconds: number } | null>(null);
	const restarting = $derived(restart !== null);

	// a pending restart shows a countdown, then the browser follows to the new address
	$effect(() => {
		if (!restarting) return;
		const timer = setInterval(() => {
			untrack(() => {
				if (restart && restart.seconds > 1) restart = { ...restart, seconds: restart.seconds - 1 };
				else {
					clearInterval(timer);
					if (restart) window.location.assign(restart.origin);
				}
			});
		}, 1000);
		return () => clearInterval(timer);
	});
</script>

<SectionCard title={m.sites_panel_title()} description={m.sites_panel_desc()}>
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<form
		id="panel-form"
		method="POST"
		action="?tab=panel&/panel"
		class="flex min-w-0 flex-col gap-4"
		onkeydown={(e: KeyboardEvent) => {
			// Enter in the field asks for the same confirmation as the button
			if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
				e.preventDefault();
				confirming = true;
			}
		}}
		use:enhance={send.enhance}
	>
		<FormError message={send.error ?? undefined} />
		{#if restart}
			<Notice
				title={m.sites_panel_restarting({ seconds: restart.seconds, origin: restart.origin })}
				testid="panel-restart"
			/>
		{/if}
		<SettingRow label={m.sites_panel_current()} description={m.sites_panel_current_desc()}>
			{#snippet control()}
				<code class="min-w-0 text-sm break-all" data-testid="panel-origin">
					{panel.origin || '-'}
				</code>
			{/snippet}
		</SettingRow>
		<TextField
			id="panel-domain"
			name="domain"
			label={m.sites_panel_domain()}
			help={m.sites_panel_domain_help()}
			error={send.fieldErrors.domain}
			bind:value={domain}
			inputmode="url"
		/>
		<SwitchRow
			id="panel-tls"
			name="tls"
			values={['1', '0']}
			label={m.sites_field_tls()}
			description={m.sites_panel_tls_desc()}
			bind:checked={tls}
		/>
		{#if domain.trim()}
			<RedirectFields
				idPrefix="panel"
				{domain}
				showHttps={tls}
				note={m.sites_panel_canonical_note()}
				bind:canonical
				bind:https
			/>
		{/if}
		<div>
			<LoadingButton
				type="button"
				class="tap"
				loading={send.busy}
				disabled={restarting}
				onclick={() => (confirming = true)}
			>
				{m.sites_panel_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>

<AlertDialog.Root bind:open={confirming}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>
				{onlyRedirects ? m.sites_panel_confirm_routing_title() : m.sites_panel_confirm_title()}
			</AlertDialog.Title>
			<AlertDialog.Description>
				{onlyRedirects ? m.sites_panel_confirm_routing_desc() : m.sites_panel_confirm_desc()}
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.action_cancel()}</AlertDialog.Cancel>
			<AlertDialog.Action
				class="bg-destructive text-on-accent hover:bg-destructive/90"
				type="submit"
				form="panel-form"
				onclick={() => (confirming = false)}
			>
				{onlyRedirects ? m.sites_panel_confirm_routing() : m.sites_panel_confirm()}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
