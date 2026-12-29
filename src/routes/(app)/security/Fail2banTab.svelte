<script lang="ts">
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import ShieldAlertIcon from '@lucide/svelte/icons/shield-alert';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import { Button } from '#lib/components/ui/button/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { isIpAddress } from '#lib/security.js';
	import type { ActiveSecurity, Ban, BansPage, Fail2banView } from '#lib/security.js';
	import { page } from '$app/state';
	import { UrlSearch } from '#lib/url-search.svelte.js';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import LoadMore from '#lib/components/app/LoadMore.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';

	let {
		fail2ban,
		clientIp,
		active = $bindable(null)
	}: { fail2ban: Fail2banView; clientIp: string; active: ActiveSecurity } = $props();

	// the banned addresses: searched on the server, a page at a time as the list is scrolled
	const finder = new UrlSearch((q) => {
		const p = new URLSearchParams([['tab', 'fail2ban'], ...(q ? [['q', q]] : [])]);
		return `?${p.toString()}`;
	});
	// pages loaded after the first one; a new first page (a search, a refresh, a ban) drops them
	let loaded = $state.raw<{ from: BansPage; items: Ban[]; next: number | null } | null>(null);
	const current = $derived(loaded?.from === fail2ban.bans ? loaded : null);
	const next = $derived(current ? current.next : fail2ban.bans.next);
	async function loadMore(): Promise<boolean> {
		if (next === null) return true;
		const from = fail2ban.bans;
		const q = page.url.searchParams.get('q') ?? '';
		const params = new URLSearchParams({ q, offset: String(next) });
		const got = await getJson<Replies['security/bans']>(
			`/api/security/bans?${params.toString()}`
		).catch(() => null);
		// said at the end of the list, where the rest would have been
		if (!got) return false;
		if (from !== fail2ban.bans) return true;
		loaded = { from, items: [...(current?.items ?? []), ...got.items], next: got.next };
		return true;
	}
	const allBanned = $derived(fail2ban.jails.reduce((n, j) => n + j.currentlyBanned, 0));

	let maxretry = $state('');
	let findtime = $state('');
	let bantime = $state('');
	let ignoreip = $state('');
	const savedIgnore = $derived((fail2ban.config?.ignoreip ?? []).join('\n'));
	syncForm(
		() => fail2ban.config,
		(c) => {
			maxretry = String(c?.maxretry ?? 5);
			findtime = c?.findtime ?? '10m';
			bantime = c?.bantime ?? '1h';
			ignoreip = (c?.ignoreip ?? []).join('\n');
		}
	);
	const ignoreList = $derived(ignoreip.split(/[\s,]+/).filter(Boolean));
	const changed = $derived(
		maxretry !== String(fail2ban.config?.maxretry ?? 5) ||
			findtime !== (fail2ban.config?.findtime ?? '10m') ||
			bantime !== (fail2ban.config?.bantime ?? '1h') ||
			ignoreList.join('\n') !== savedIgnore
	);
	// the address this page is opened from, offered while it is not on the list
	const mine = $derived(isIpAddress(clientIp) && !ignoreList.includes(clientIp) ? clientIp : null);
	function addMine(): void {
		if (mine) ignoreip = [...ignoreList, mine].join('\n');
	}
	const bans = $derived([...fail2ban.bans.items, ...(current?.items ?? [])]);

	function review(event: SubmitEvent): void {
		event.preventDefault();
		active = {
			kind: 'f2bConfig',
			fields: { maxretry, findtime, bantime, ignoreip: ignoreList.join('\n') }
		};
	}

	type Jail = Fail2banView['jails'][number];
</script>

{#snippet ipCell(b: Ban)}
	<span class="font-mono text-sm wrap-anywhere">{b.ip}</span>
	<span class="text-sm text-muted-foreground md:hidden">{b.jail}</span>
{/snippet}

{#if !fail2ban.installed}
	<SectionCard
		title={m.security_f2b_install_title()}
		icon={ShieldAlertIcon}
		description={m.security_f2b_install_desc()}
		layout="stack"
		data-testid="fail2ban-install"
	>
		<ul class="list-disc space-y-1 pl-5 text-sm">
			<li>{m.security_f2b_install_item_package()}</li>
			<li>{m.security_f2b_install_item_jail()}</li>
			<li>{m.security_f2b_install_item_defaults()}</li>
		</ul>
		<div>
			<Button class="tap" onclick={() => (active = { kind: 'f2bInstall' })}>
				{m.security_f2b_install()}
			</Button>
		</div>
	</SectionCard>
{:else}
	<CardGrid>
		<SectionCard
			title={m.security_f2b_status_title()}
			description={m.security_f2b_status_desc()}
			layout="stack"
		>
			{#snippet tools()}
				<RefreshButton scope="security" />
			{/snippet}

			<div data-testid="f2b-state">
				<StatusBadge
					tone={fail2ban.active ? 'ok' : 'err'}
					text={fail2ban.active ? m.security_f2b_active() : m.security_f2b_inactive()}
				/>
			</div>
			<SwitchRow
				label={m.security_f2b_switch()}
				description={m.security_f2b_switch_desc()}
				checked={fail2ban.active}
				onchange={(on: boolean) => (active = { kind: 'f2bActive', enable: on })}
			/>
			<RecordTable
				label={m.security_f2b_jails_table()}
				testid="jails-table"
				items={fail2ban.jails}
				empty={{
					title: m.security_f2b_jails_empty_title(),
					description: m.security_f2b_jails_empty_desc()
				}}
				rowKey={(j: Jail) => j.name}
				row={(j: Jail) => ({ 'data-testid': 'jail-row', 'data-name': j.name })}
				columns={[
					{ label: m.security_col_jail(), text: (j: Jail) => j.name },
					{
						label: m.security_col_failed(),
						text: (j: Jail) =>
							m.security_f2b_pair({ current: j.currentlyFailed, total: j.totalFailed })
					},
					{
						label: m.security_col_banned(),
						text: (j: Jail) =>
							m.security_f2b_pair({ current: j.currentlyBanned, total: j.totalBanned })
					}
				]}
			/>
		</SectionCard>

		<SectionCard title={m.security_f2b_config_title()} description={m.security_f2b_config_desc()}>
			<form class="flex flex-col gap-4" onsubmit={review} data-testid="f2b-form">
				<NumberField
					id="f2b-maxretry"
					name="maxretry"
					label={m.security_f2b_maxretry()}
					help={m.security_f2b_maxretry_help()}
					min={1}
					max={20}
					bind:value={maxretry}
					required
				/>
				<TextField
					id="f2b-findtime"
					name="findtime"
					label={m.security_f2b_findtime()}
					help={m.security_f2b_findtime_help()}
					bind:value={findtime}
					required
				/>
				<TextField
					id="f2b-bantime"
					name="bantime"
					label={m.security_f2b_bantime()}
					help={m.security_f2b_bantime_help()}
					bind:value={bantime}
					required
				/>
				<div class="flex min-w-0 flex-col gap-2">
					<TextareaField
						id="f2b-ignoreip"
						name="ignoreip"
						label={m.security_f2b_ignoreip()}
						help={m.security_f2b_ignoreip_help()}
						rows={3}
						mono
						bind:value={ignoreip}
					/>
					{#if mine}
						<div>
							<!-- an IPv6 address is wider than a phone -->
							<Button
								type="button"
								variant="secondary"
								class="tap h-auto max-w-full py-2 text-left wrap-anywhere whitespace-normal"
								onclick={addMine}
							>
								{m.security_f2b_ignoreip_mine({ ip: mine })}
							</Button>
						</div>
					{/if}
				</div>
				<div>
					<Button type="submit" class="tap" disabled={!changed}>{m.security_f2b_save()}</Button>
				</div>
			</form>
		</SectionCard>
	</CardGrid>

	<SectionCard title={m.security_f2b_banned_title()} description={m.security_f2b_banned_desc()}>
		{#snippet tools()}
			<form
				method="GET"
				class="contents"
				onsubmit={(e) => {
					e.preventDefault();
					finder.search(true);
				}}
			>
				<SearchField
					address={false}
					id="banned-search"
					label={m.security_f2b_search()}
					count={allBanned}
					bind:value={finder.query}
				/>
			</form>
			<RefreshButton scope="security" />
			{#if fail2ban.jails.length > 0}
				<AddButton label={m.security_ban()} onclick={() => (active = { kind: 'ban' })} />
			{/if}
		{/snippet}

		<RecordTable
			label={m.security_f2b_banned_table()}
			testid="banned-table"
			items={bans}
			pageSize={Infinity}
			empty={{
				title: m.security_f2b_banned_empty_title(),
				description: m.security_f2b_banned_empty_desc()
			}}
			rowKey={(b: Ban) => `${b.jail}/${b.ip}`}
			row={(b: Ban) => ({ 'data-testid': 'banned-row', 'data-ip': b.ip })}
			columns={[
				{ label: m.security_col_ip(), main: true, wrap: true, cell: ipCell },
				{ label: m.security_col_jail(), hideBelow: 'md', text: (b: Ban) => b.jail }
			]}
		>
			{#snippet actions(b: Ban)}
				<RowIconButton
					icon={ShieldOffIcon}
					label={m.security_unban_label({ ip: b.ip })}
					title={m.security_unban()}
					onclick={() => (active = { kind: 'unban', jail: b.jail, ip: b.ip })}
				/>
			{/snippet}
		</RecordTable>
		<LoadMore more={next !== null} load={loadMore} />
	</SectionCard>
{/if}
