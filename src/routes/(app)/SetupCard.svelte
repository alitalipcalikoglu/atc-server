<script lang="ts">
	// What the panel runs on and what a finished setup has; an open row links to the page that fixes it.
	import type { Snippet } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { SetupStatus } from '#lib/server/panel/setup-status.js';
	import type { SetupCheck, SetupCheckId, SetupState } from '#lib/setup-checks.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

	let {
		setup,
		agentSocketPath,
		dialogs = {},
		children
	}: {
		setup: SetupStatus;
		agentSocketPath: string;
		/** Rows fixed in a dialog on this page instead of on their own page. */
		dialogs?: Partial<Record<SetupCheckId, () => void>>;
		children?: Snippet;
	} = $props();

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
					: setup.httpsOn
						? m.setup_https_own()
						: m.setup_https_off(),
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

<SectionCard
	title={m.install_title()}
	description={m.setup_card_progress({ done, total: setup.checks.length })}
	layout="rows"
	data-testid="home-setup"
>
	{#each setup.checks as c (c.id)}
		<div data-testid="setup-check" data-id={c.id} data-state={c.state}>
			<SettingRow label={labels[c.id]()} description={helps[c.id]()}>
				{#snippet control()}
					<StatusBadge tone={tones[c.state]} text={badge(c)} />
					{#if c.state !== 'ok' && dialogs[c.id]}
						<Button
							variant="secondary"
							class="tap"
							aria-label={m.setup_open_label({ name: labels[c.id]() })}
							onclick={dialogs[c.id]}
						>
							{m.setup_open_dialog()}
						</Button>
					{:else if c.href}
						<Button
							href={href(c.href)}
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
</SectionCard>
