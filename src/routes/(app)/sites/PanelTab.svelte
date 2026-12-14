<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	/** Time for the panel to restart (and Caddy to obtain a certificate) before the redirect. */
	const COUNTDOWN_SECONDS = 5;

	let { panel }: { panel: { domain: string; tls: boolean; origin: string } } = $props();

	let domain = $state(untrack(() => panel.domain));
	let tls = $state(untrack(() => panel.tls));
	let busy = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});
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

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_panel_title()}</h2></Card.Title>
		<Card.Description>{m.sites_panel_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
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
			use:enhance={() => {
				busy = true;
				error = null;
				fieldErrors = {};
				return ({ result }) => {
					busy = false;
					const data = result.type === 'success' ? result.data : undefined;
					if (data?.ok && data.changed) {
						restart = { origin: String(data.origin), seconds: COUNTDOWN_SECONDS };
					} else if (data?.ok) {
						toast.info(m.sites_panel_unchanged());
					} else if (data) {
						error = typeof data.error === 'string' ? data.error : m.sites_error_invalid();
						fieldErrors = (data.fieldErrors as Record<string, string> | undefined) ?? {};
					} else {
						error = m.sites_error_invalid();
					}
				};
			}}
		>
			<FormError message={error ?? undefined} />
			{#if restart}
				<Alert.Root role="status" data-testid="panel-restart">
					<Alert.Title>
						{m.sites_panel_restarting({ seconds: restart.seconds, origin: restart.origin })}
					</Alert.Title>
				</Alert.Root>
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
				error={fieldErrors.domain}
				bind:value={domain}
				inputmode="url"
			/>
			<input type="hidden" name="tls" value={tls ? '1' : '0'} />
			<SettingRow label={m.sites_field_tls()} description={m.sites_panel_tls_desc()}>
				{#snippet control()}
					<Switch id="panel-tls" bind:checked={tls} aria-label={m.sites_field_tls()} />
				{/snippet}
			</SettingRow>
			<div>
				<LoadingButton
					type="button"
					class="tap"
					loading={busy}
					disabled={restarting}
					onclick={() => (confirming = true)}
				>
					{m.sites_panel_save()}
				</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<AlertDialog.Root bind:open={confirming}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{m.sites_panel_confirm_title()}</AlertDialog.Title>
			<AlertDialog.Description>{m.sites_panel_confirm_desc()}</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.action_cancel()}</AlertDialog.Cancel>
			<AlertDialog.Action
				class="bg-destructive text-on-accent hover:bg-destructive/90"
				type="submit"
				form="panel-form"
				onclick={() => (confirming = false)}
			>
				{m.sites_panel_confirm()}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
