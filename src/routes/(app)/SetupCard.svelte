<script lang="ts">
	// What the panel runs on and what a finished setup has; an open row links to the page that fixes it.
	import { resolve } from '$app/paths';
	import type { Snippet } from 'svelte';
	import type { ResolvablePath } from '#lib/paths.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { SetupStatus } from '#lib/server/setup-status.js';
	import type { SetupCheck, SetupCheckId, SetupState } from '#lib/setup-checks.js';

	let {
		setup,
		agentSocketPath,
		children
	}: { setup: SetupStatus; agentSocketPath: string; children?: Snippet } = $props();

	const tones: Record<SetupState, Tone> = {
		ok: 'ok',
		todo: 'warn',
		error: 'err',
		unknown: 'muted'
	};
	const labels: Record<SetupCheckId, () => string> = {
		database: m.install_db,
		agent: m.install_agent,
		caddy: m.setup_caddy,
		domain: m.setup_domain,
		https: m.setup_https,
		twoFactor: m.setup_2fa,
		backup: m.setup_backup,
		notifications: m.setup_notifications
	};
	/** Badge text when the row is fine and when it is open. */
	const texts: Record<SetupCheckId, [() => string, () => string]> = {
		database: [m.status_ready, m.status_error],
		agent: [m.server_agent_connected, m.status_missing],
		caddy: [m.services_state_active, m.services_state_inactive],
		domain: [m.setup_domain_ok, m.setup_domain_todo],
		https: [m.setup_https_ok, m.sites_cert_none],
		twoFactor: [m.setup_2fa_ok, m.setup_2fa_todo],
		backup: [m.setup_backup_ok, m.setup_backup_todo],
		notifications: [m.setup_notifications_ok, m.setup_notifications_todo]
	};
	const helps: Record<SetupCheckId, () => string> = {
		database: m.setup_db_desc,
		agent: () => m.install_agent_path({ path: agentSocketPath }),
		caddy: m.setup_caddy_desc,
		domain: () => setup.domain ?? m.setup_domain_desc(),
		https: () =>
			setup.certNotAfter
				? m.setup_https_until({ date: formatDateTime(setup.certNotAfter) })
				: setup.domain
					? m.setup_https_desc()
					: m.setup_https_needs_domain(),
		twoFactor: m.setup_2fa_desc,
		backup: m.setup_backup_desc,
		notifications: () =>
			setup.enabledChannels > 0
				? m.setup_notifications_count({ count: setup.enabledChannels })
				: m.setup_notifications_desc()
	};
	const badge = (c: SetupCheck): string => {
		if (c.state === 'unknown') return m.services_state_other();
		// HTTPS is switched on but the certificate is not there (yet, or any more)
		if (c.id === 'https' && setup.domain && c.state === 'error') return m.sites_cert_expired();
		if (c.id === 'https' && setup.httpsOn && c.state === 'todo') return m.sites_cert_renewal_due();
		return texts[c.id][c.state === 'ok' ? 0 : 1]();
	};
	const done = $derived(setup.checks.filter((c) => c.state === 'ok').length);
</script>

<Card.Root data-testid="home-setup">
	<ListHeader
		title={m.install_title()}
		description={m.setup_card_progress({ done, total: setup.checks.length })}
	/>
	<Card.Content class="divide-y">
		{#each setup.checks as c (c.id)}
			<div data-testid="setup-check" data-id={c.id} data-state={c.state}>
				<SettingRow label={labels[c.id]()} description={helps[c.id]()}>
					{#snippet control()}
						<StatusBadge tone={tones[c.state]} text={badge(c)} />
						{#if c.href}
							<Button
								href={resolve(localizeHref(c.href) as ResolvablePath)}
								variant="secondary"
								class="tap"
								aria-label={m.setup_open_label({ name: labels[c.id]() })}
							>
								{m.setup_open()}
							</Button>
						{/if}
					{/snippet}
				</SettingRow>
			</div>
		{/each}
		{@render children?.()}
	</Card.Content>
</Card.Root>
