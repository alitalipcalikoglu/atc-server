<script lang="ts">
	// Mail: the optional mail server of this server, its domains, mailboxes and aliases.
	import { jobIdOf } from '#lib/job-id.js';
	import MailIcon from '@lucide/svelte/icons/mail';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import DockerSetup from '#lib/components/docker/DockerSetup.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { MAIL_PASSWORD_MIN, MAIL_TABS, type MailTab } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import AccountsTab from './AccountsTab.svelte';
	import AliasesTab from './AliasesTab.svelte';
	import DnsTab from './DnsTab.svelte';
	import DomainsTab from './DomainsTab.svelte';
	import ScoreTab from './ScoreTab.svelte';
	import SendingTab from './SendingTab.svelte';
	import ServerTab from './ServerTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const mail = $derived(data.mail);
	const localNames = $derived(mail.localMail.map((p) => p.name).join(', '));
	let installing = $state(false);
	let jobId = $state<string | null>(null);
	let jobTitle = $state('');
	const follow = (title: string, d: Record<string, unknown>): void => {
		jobTitle = title;
		jobId = jobIdOf(d);
	};

	const labels: Record<MailTab, () => string> = {
		accounts: m.mail_tab_accounts,
		aliases: m.mail_tab_aliases,
		domains: m.mail_tab_domains,
		dns: m.mail_tab_dns,
		sending: m.mail_tab_sending,
		score: m.mail_tab_score,
		server: m.mail_tab_server
	};
</script>

<PageTitle section={mail.server ? `${labels[data.tab]()} · ${m.nav_mail()}` : m.nav_mail()} />

<PageHeader title={m.nav_mail()}>
	{#snippet meta()}{m.mail_page_desc()}{/snippet}
	{#snippet docs()}<DocsLink doc="mail" tab={data.tab} />{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="mail" />
{#if mail.server}
	{@const server = mail.server}
	<PageTabs tabs={MAIL_TABS} {labels} value={data.tab}>
		{#snippet children(tab: MailTab)}
			{#if tab === 'accounts'}
				<AccountsTab {mail} {server} sizes={data.sizes} />
			{:else if tab === 'aliases'}
				<AliasesTab {mail} />
			{:else if tab === 'domains'}
				<DomainsTab {mail} onjob={follow} />
			{:else if tab === 'dns'}
				<DnsTab {mail} domain={data.dnsOf} provider={data.dnsReady} />
			{:else if tab === 'sending'}
				<SendingTab {mail} {server} queue={data.queue} onjob={follow} />
			{:else if tab === 'score'}
				<ScoreTab {server} score={data.score} provider={data.dnsReady} reports={data.reports} />
			{:else}
				<ServerTab {mail} {server} webmail={data.webmail} bans={data.bans} onjob={follow} />
			{/if}
		{/snippet}
	</PageTabs>
{:else}
	<DockerSetup installed={mail.dockerReady} ready={mail.dockerReady ?? false} />
	{#if mail.busyPorts.length}
		<Notice tone="warn" title={m.mail_busy_ports_title()} testid="mail-ports">
			{#if localNames}
				<p>{m.mail_busy_local({ ports: mail.busyPorts.join(', '), name: localNames })}</p>
				<div class="mt-2">
					<ConfirmForm
						action={act('freePorts')}
						label={m.mail_free_ports({ name: localNames })}
						title={m.mail_free_ports_title({ name: localNames })}
						description={m.mail_free_ports_desc()}
						confirmLabel={m.mail_free_ports_confirm()}
						done={() => m.mail_free_ports_done({ name: localNames })}
					/>
				</div>
			{:else}
				{m.mail_busy_ports({ ports: mail.busyPorts.join(', ') })}
			{/if}
		</Notice>
	{/if}
	<SectionCard
		title={m.mail_install_title()}
		icon={MailIcon}
		description={m.mail_install_desc()}
		layout="stack"
		data-testid="mail-install"
	>
		{#if mail.kept}<Muted>{m.mail_install_kept({ count: mail.kept })}</Muted>{/if}
		<div>
			<Button
				class="tap"
				disabled={!mail.dockerReady || mail.busyPorts.length > 0}
				onclick={() => (installing = true)}
			>
				{m.mail_install()}
			</Button>
		</div>
	</SectionCard>
{/if}

<JobDialog bind:jobId title={jobTitle} />

{#if installing}
	<FormDialog
		bind:open={installing}
		title={m.mail_install_dialog_title()}
		description={m.mail_install_dialog_desc()}
		action={act('install')}
		submitLabel={m.mail_install_submit()}
		onsuccess={(d: Record<string, unknown>) => follow(m.mail_job_install(), d)}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="mail-hostname"
				name="hostname"
				label={m.mail_hostname()}
				help={m.mail_hostname_help()}
				value={mail.suggestedHost}
				maxlength={253}
				error={errors.hostname}
				required
			/>
			{#if mail.kept}
				<Muted>{m.mail_install_kept({ count: mail.kept })}</Muted>
			{:else}
				<TextField
					id="mail-address"
					name="address"
					label={m.mail_address()}
					help={m.mail_address_help()}
					maxlength={254}
					error={errors.address}
					required
				/>
				<NewPasswordFields
					idPrefix="mail-"
					label={m.mail_password()}
					confirmLabel={m.mail_password_confirm()}
					help={m.mail_password_help({ min: MAIL_PASSWORD_MIN })}
					{errors}
				/>
			{/if}
		{/snippet}
	</FormDialog>
{/if}
