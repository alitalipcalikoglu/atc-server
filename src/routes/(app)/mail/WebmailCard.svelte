<script lang="ts">
	// Mail › Server: the webmail, an app of the store: set up here with what the page knows, then
	// switched off and on.
	import MailOpenIcon from '@lucide/svelte/icons/mail-open';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import InstallDialog from '#lib/components/store/InstallDialog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { routeAction } from '#lib/action-url.js';
	import { href } from '#lib/href.js';
	import type { WebmailView } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { StoreItem } from '#lib/store.js';

	let {
		webmail,
		enabled,
		onjob
	}: {
		webmail: WebmailView;
		/** The mail server is switched on. */
		enabled: boolean;
		onjob: (title: string, data: Record<string, unknown>) => void;
	} = $props();
	let installing = $state<StoreItem | null>(null);
	let power = $state<{ on: boolean } | null>(null);

	const states = {
		running: m.store_state_running,
		partial: m.store_state_partial,
		starting: m.store_state_starting,
		unhealthy: m.store_state_unhealthy,
		stopped: m.store_state_stopped,
		unknown: m.store_state_unknown,
		unfinished: m.store_state_unfinished,
		busy: m.store_state_busy
	} as const;
	const app = $derived(webmail.installed);
</script>

<SectionCard
	title={m.mail_webmail_title()}
	icon={MailOpenIcon}
	description={m.mail_webmail_desc()}
	layout={app ? 'rows' : 'stack'}
	data-testid="mail-webmail"
>
	{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
	{#if app}
		<SwitchRow
			label={m.mail_webmail_on()}
			description={m.mail_webmail_on_desc()}
			checked={app.state === 'running' || app.state === 'partial'}
			disabled={app.state === 'busy'}
			onchange={(on: boolean) => (power = { on })}
		/>
		<KeyValue
			items={[
				{ label: m.mail_state(), value: states[app.state]() },
				{ label: m.mail_webmail_address(), value: app.site?.domain ?? m.store_no_site() }
			]}
		/>
		<Muted>
			{#if app.site}
				<a
					class="underline"
					href="{app.site.https ? 'https' : 'http'}://{app.site.domain}"
					target="_blank"
					rel="noopener noreferrer"
				>
					{m.mail_webmail_open()}
				</a>
				·
				<a class="underline" href={href(`/sites/${app.site.id}`)}>{m.mail_webmail_site()}</a> ·
			{/if}
			<a class="underline" href={href('/store?tab=installed')}>{m.mail_webmail_manage()}</a>
		</Muted>
	{:else}
		<div>
			<Button
				variant="secondary"
				class="tap"
				disabled={!enabled}
				onclick={() => (installing = webmail.item)}
			>
				{m.mail_webmail_install()}
			</Button>
		</div>
	{/if}
</SectionCard>

<InstallDialog
	bind:item={installing}
	stacks={webmail.stacks}
	dnsReady={webmail.dnsReady}
	domain={webmail.suggested}
	https
	action={routeAction('/store', 'install')}
/>

{#if power && app}
	{@const on = power.on}
	<FormDialog
		bind:open={
			() => power !== null,
			(v) => {
				if (!v) power = null;
			}
		}
		danger={!on}
		title={on ? m.mail_webmail_on_title() : m.mail_webmail_off_title()}
		description={on ? m.mail_webmail_on_text() : m.mail_webmail_off_text()}
		action={routeAction('/docker', 'stackVerb')}
		fields={{ name: app.stack, verb: on ? 'up' : 'down' }}
		submitLabel={on ? m.mail_on_submit() : m.mail_off_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(m.mail_webmail_title(), d)}
	/>
{/if}
