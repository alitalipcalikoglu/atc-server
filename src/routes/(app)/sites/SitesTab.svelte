<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RocketIcon from '@lucide/svelte/icons/rocket';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { CaddyInfo } from '#lib/server/caddy/status.js';
	import {
		certTone,
		domainSummary,
		type CertKind,
		type ActiveSite,
		type CertState,
		type SiteKind,
		type SiteView
	} from '#lib/sites.js';

	type Row = SiteView & { cert: CertState };

	let {
		sites,
		caddy,
		active = $bindable(null)
	}: { sites: readonly Row[]; caddy: CaddyInfo | null; active: ActiveSite } = $props();

	const kindLabels: Record<SiteKind, () => string> = {
		static: m.sites_kind_static,
		proxy: m.sites_kind_proxy,
		app: m.sites_kind_app
	};
	const certLabel = (c: CertState): string => {
		const labels: Record<CertKind, () => string> = {
			valid: () => m.sites_cert_valid({ date: c.notAfter?.slice(0, 10) ?? '' }),
			renewal_due: m.sites_cert_renewal_due,
			expired: m.sites_cert_expired,
			none: m.sites_cert_none,
			unknown: m.sites_cert_unknown
		};
		return labels[c.kind]();
	};
	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);

	let query = $state('');
	const visible = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return sites.filter(
			(s) =>
				q === '' ||
				s.name.toLowerCase().includes(q) ||
				s.id.includes(q) ||
				s.domains.some((d) => d.toLowerCase().includes(q))
		);
	});
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_list_title()}</h2></Card.Title>
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
			{m.sites_list_desc()}
		</Card.Description>
		{#if sites.length > 0}
			<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-stretch">
				<SearchField id="site-filter" label={m.sites_filter_label()} bind:value={query} />
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		{#if caddy}
			<div class="flex min-w-0 flex-wrap items-center gap-2" data-testid="caddy-status">
				<span class="text-sm font-medium">{m.sites_caddy_label()}</span>
				{#if !caddy.reachable}
					<StatusBadge tone="err" text={m.sites_caddy_unreachable()} />
				{:else if caddy.running}
					<StatusBadge tone="ok" text={m.sites_caddy_running()} />
				{:else}
					<StatusBadge tone="err" text={m.sites_caddy_stopped()} />
				{/if}
				{#if caddy.version}
					<span class="text-sm text-muted-foreground">
						{m.sites_caddy_version({ version: caddy.version })}
					</span>
				{/if}
			</div>
		{/if}
		{#if sites.length === 0}
			<EmptyState
				icon={GlobeIcon}
				title={m.sites_empty_title()}
				description={m.sites_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.sites_filter_empty_title()} description={m.sites_filter_empty_desc()} />
		{:else}
			<Table.Root aria-label={m.sites_table_label()} data-testid="sites-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.sites_col_site()}</Table.Head>
						<Table.Head class="whitespace-nowrap">{m.sites_col_enabled()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.sites_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as s (s.id)}
						{@const d = domainSummary(s.domains)}
						<Table.Row data-testid="site-row" data-id={s.id} data-name={s.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									{#if s.kind === 'static'}
										<a
											class="tap flex min-w-0 items-center font-medium break-all hover:underline"
											href={href(`/sites/${s.id}`)}
										>
											{s.name}
										</a>
									{:else}
										<span class="font-medium break-all">{s.name}</span>
									{/if}
									<div class="min-w-0 text-sm break-all text-muted-foreground">
										<span data-testid="site-domain">{d.first}</span>
										{#if d.more > 0}
											<span class="whitespace-nowrap" title={s.domains.slice(1).join(', ')}>
												{m.sites_domains_more({ count: d.more })}
											</span>
										{/if}
										{#if s.kind === 'proxy'}
											<span class="whitespace-nowrap">→ {s.upstream}</span>
										{:else if s.kind === 'app'}
											<span class="whitespace-nowrap">→ {s.appName}</span>
										{/if}
									</div>
									<div class="flex flex-wrap items-center gap-1.5">
										<StatusBadge tone="info" text={kindLabels[s.kind]()} />
										<span data-testid="site-cert" data-kind={s.cert.kind}>
											<StatusBadge tone={certTone(s.cert.kind)} text={certLabel(s.cert)} />
										</span>
									</div>
								</div>
							</Table.Cell>
							<Table.Cell class="pl-3">
								<Switch
									bind:checked={() => s.enabled, () => (active = { kind: 'toggle', site: s })}
									aria-label={m.sites_enabled_switch({ name: s.name })}
								/>
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="outline"
												size="icon"
												class="tap"
												aria-label={m.sites_row_menu({ name: s.name })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item
											class="tap"
											onSelect={() => (active = { kind: 'edit', site: s })}
										>
											<PencilIcon />{m.sites_edit()}
										</DropdownMenu.Item>
										{#if s.kind === 'static'}
											<DropdownMenu.Item class="tap">
												{#snippet child({ props })}
													<a {...props} href={href(`/sites/${s.id}?tab=deploy`)}>
														<RocketIcon />{m.sites_deploy()}
													</a>
												{/snippet}
											</DropdownMenu.Item>
										{/if}
										<DropdownMenu.Separator />
										<DropdownMenu.Item
											class="tap"
											variant="destructive"
											onSelect={() => (active = { kind: 'delete', site: s })}
										>
											<Trash2Icon />{m.sites_delete()}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
