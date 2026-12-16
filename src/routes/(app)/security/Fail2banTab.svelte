<script lang="ts">
	import ShieldAlertIcon from '@lucide/svelte/icons/shield-alert';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import * as Table from '#lib/components/ui/table/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import type { ActiveSecurity, Fail2banView } from '#lib/security.js';
	import * as m from '#lib/paraglide/messages.js';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import { syncForm } from '#lib/form-sync.svelte.js';

	let { fail2ban, active = $bindable(null) }: { fail2ban: Fail2banView; active: ActiveSecurity } =
		$props();

	let maxretry = $state('');
	let findtime = $state('');
	let bantime = $state('');
	syncForm(
		() => fail2ban.config,
		(c) => {
			maxretry = String(c?.maxretry ?? 5);
			findtime = c?.findtime ?? '10m';
			bantime = c?.bantime ?? '1h';
		}
	);
	const changed = $derived(
		maxretry !== String(fail2ban.config?.maxretry ?? 5) ||
			findtime !== (fail2ban.config?.findtime ?? '10m') ||
			bantime !== (fail2ban.config?.bantime ?? '1h')
	);
	const bans = $derived(
		fail2ban.jails.flatMap((j) => j.bannedIps.map((ip) => ({ jail: j.name, ip })))
	);

	function review(event: SubmitEvent): void {
		event.preventDefault();
		active = { kind: 'f2bConfig', fields: { maxretry, findtime, bantime } };
	}
</script>

{#if !fail2ban.installed}
	<Card.Root data-testid="fail2ban-install">
		<Card.Header>
			<Card.Title>
				<h2 class="flex items-center gap-2">
					<ShieldAlertIcon class="size-5" aria-hidden="true" />
					{m.security_f2b_install_title()}
				</h2>
			</Card.Title>
			<Card.Description>{m.security_f2b_install_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<ul class="list-disc space-y-1 pl-5 text-sm">
				<li>{m.security_f2b_install_item_apt()}</li>
				<li>{m.security_f2b_install_item_jail()}</li>
				<li>{m.security_f2b_install_item_defaults()}</li>
			</ul>
			<div>
				<Button class="tap" onclick={() => (active = { kind: 'f2bInstall' })}>
					{m.security_f2b_install()}
				</Button>
			</div>
		</Card.Content>
	</Card.Root>
{:else}
	<CardGrid>
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.security_f2b_status_title()}</h2></Card.Title>
				<Card.Description>{m.security_f2b_status_desc()}</Card.Description>
				<Card.Action><RefreshButton scope="security" /></Card.Action>
			</Card.Header>
			<Card.Content class="flex flex-col gap-4">
				<div data-testid="f2b-state">
					<StatusBadge
						tone={fail2ban.active ? 'ok' : 'err'}
						text={fail2ban.active ? m.security_f2b_active() : m.security_f2b_inactive()}
					/>
				</div>
				{#if fail2ban.jails.length === 0}
					<EmptyState
						title={m.security_f2b_jails_empty_title()}
						description={m.security_f2b_jails_empty_desc()}
					/>
				{:else}
					<Table.Root aria-label={m.security_f2b_jails_table()} data-testid="jails-table">
						<Table.Header>
							<Table.Row>
								<Table.Head>{m.security_col_jail()}</Table.Head>
								<Table.Head>{m.security_col_failed()}</Table.Head>
								<Table.Head>{m.security_col_banned()}</Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each fail2ban.jails as j (j.name)}
								<Table.Row data-testid="jail-row" data-name={j.name}>
									<Table.Cell class="font-medium">{j.name}</Table.Cell>
									<Table.Cell class="text-sm tabular-nums">
										{m.security_f2b_pair({ current: j.currentlyFailed, total: j.totalFailed })}
									</Table.Cell>
									<Table.Cell class="text-sm tabular-nums">
										{m.security_f2b_pair({ current: j.currentlyBanned, total: j.totalBanned })}
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.security_f2b_config_title()}</h2></Card.Title>
				<Card.Description>{m.security_f2b_config_desc()}</Card.Description>
			</Card.Header>
			<Card.Content>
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
						help={m.security_f2b_time_help()}
						bind:value={findtime}
						required
					/>
					<TextField
						id="f2b-bantime"
						name="bantime"
						label={m.security_f2b_bantime()}
						help={m.security_f2b_time_help()}
						bind:value={bantime}
						required
					/>
					<div>
						<Button type="submit" class="tap" disabled={!changed}>{m.security_f2b_save()}</Button>
					</div>
				</form>
			</Card.Content>
		</Card.Root>
	</CardGrid>

	<Card.Root>
		<ListHeader title={m.security_f2b_banned_title()} description={m.security_f2b_banned_desc()}>
			<RefreshButton scope="security" />
			{#if fail2ban.jails.length > 0}
				<AddButton label={m.security_ban()} onclick={() => (active = { kind: 'ban' })} />
			{/if}
		</ListHeader>
		<Card.Content>
			{#if bans.length === 0}
				<EmptyState
					title={m.security_f2b_banned_empty_title()}
					description={m.security_f2b_banned_empty_desc()}
				/>
			{:else}
				<Table.Root aria-label={m.security_f2b_banned_table()} data-testid="banned-table">
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.security_col_ip()}</Table.Head>
							<Table.Head class="hidden md:table-cell">{m.security_col_jail()}</Table.Head>
							<Table.Head class="text-right">
								<span class="sr-only">{m.security_col_actions()}</span>
							</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each bans as b (`${b.jail}/${b.ip}`)}
							<Table.Row data-testid="banned-row" data-ip={b.ip}>
								<Table.Cell class="w-full max-w-0 min-w-0 pr-4 whitespace-normal">
									<div class="flex min-w-0 flex-col">
										<span class="font-mono text-sm break-all">{b.ip}</span>
										<span class="text-sm text-muted-foreground md:hidden">{b.jail}</span>
									</div>
								</Table.Cell>
								<Table.Cell class="hidden md:table-cell">{b.jail}</Table.Cell>
								<Table.Cell class="text-right whitespace-nowrap">
									<Button
										type="button"
										variant="ghost"
										size="icon"
										class="tap"
										aria-label={m.security_unban_label({ ip: b.ip })}
										title={m.security_unban()}
										onclick={() => (active = { kind: 'unban', jail: b.jail, ip: b.ip })}
									>
										<ShieldOffIcon />
									</Button>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</Card.Content>
	</Card.Root>
{/if}
