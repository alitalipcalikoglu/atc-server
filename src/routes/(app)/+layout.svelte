<script lang="ts">
	import PageShell from '#lib/components/app/PageShell.svelte';
	import GlobalLoader from '#lib/components/app/GlobalLoader.svelte';
	import JobTray from '#lib/components/app/JobTray.svelte';
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import { page } from '$app/state';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import BellIcon from '@lucide/svelte/icons/bell';
	import ContainerIcon from '@lucide/svelte/icons/container';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import LayoutDashboardIcon from '@lucide/svelte/icons/layout-dashboard';
	import ServerIcon from '@lucide/svelte/icons/server';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import WorkflowIcon from '@lucide/svelte/icons/workflow';
	import type { Component } from 'svelte';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import Toaster from '#lib/components/app/Toaster.svelte';
	import { deLocalizeHref, localizeHref } from '#lib/paraglide/runtime.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	type NavItem = { label: () => string; icon: Component; path?: string };

	const items: NavItem[] = [
		{ label: m.nav_panel, icon: LayoutDashboardIcon, path: '/' },
		{ label: m.nav_server, icon: ServerIcon, path: '/server' },
		{ label: m.nav_services, icon: WorkflowIcon, path: '/services' },
		{ label: m.nav_terminal, icon: SquareTerminalIcon, path: '/terminal' },
		{ label: m.nav_files, icon: FolderIcon, path: '/files' },
		{ label: m.nav_sites, icon: GlobeIcon, path: '/sites' },
		{ label: m.nav_apps, icon: BoxesIcon, path: '/apps' },
		{ label: m.nav_docker, icon: ContainerIcon, path: '/docker' },
		{ label: m.nav_databases, icon: DatabaseIcon, path: '/databases' },
		{ label: m.nav_security, icon: ShieldIcon, path: '/security' },
		{ label: m.nav_backups, icon: HardDriveIcon, path: '/backups' },
		{ label: m.nav_notifications, icon: BellIcon, path: '/notifications' },
		{ label: m.nav_settings, icon: SettingsIcon, path: '/settings' }
	];

	const pathname = $derived(deLocalizeHref(page.url.pathname));
	// The terminal page runs under its own Content-Security-Policy, so entering and leaving it must
	// load a fresh document instead of a client-side navigation.
	function fullReload(path: string): boolean {
		return path === '/terminal' || isActive('/terminal');
	}
	function isActive(path: string): boolean {
		return path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`);
	}
</script>

<GlobalLoader />
<Sidebar.Provider>
	<Sidebar.Root>
		<Sidebar.Header>
			<div class="flex h-9 items-center gap-2 px-2 text-base font-semibold" data-testid="brand">
				<ServerIcon class="size-5" aria-hidden="true" />
				<span class="truncate">{data.appName}</span>
			</div>
		</Sidebar.Header>
		<Sidebar.Content>
			<Sidebar.Group>
				<Sidebar.GroupLabel>{m.nav_group_main()}</Sidebar.GroupLabel>
				<Sidebar.GroupContent>
					<Sidebar.Menu>
						{#each items as item (item.label())}
							<Sidebar.MenuItem>
								{#if item.path}
									<Sidebar.MenuButton isActive={isActive(item.path)} class="tap h-9">
										{#snippet child({ props })}
											<a
												{...props}
												href={resolve(localizeHref(item.path!) as ResolvablePath)}
												aria-current={isActive(item.path!) ? 'page' : undefined}
												data-sveltekit-reload={fullReload(item.path!) ? '' : undefined}
											>
												<item.icon />
												<span>{item.label()}</span>
											</a>
										{/snippet}
									</Sidebar.MenuButton>
								{:else}
									<Sidebar.MenuButton class="tap h-9" aria-disabled="true" tabindex={-1}>
										<item.icon />
										<span>{item.label()}</span>
										<Badge variant="secondary" class="ml-auto">{m.badge_soon()}</Badge>
									</Sidebar.MenuButton>
								{/if}
							</Sidebar.MenuItem>
						{/each}
					</Sidebar.Menu>
				</Sidebar.GroupContent>
			</Sidebar.Group>
		</Sidebar.Content>
		<Sidebar.Footer>
			<div class="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2">
				<span class="min-w-0 truncate text-sm font-medium" data-testid="current-user">
					{data.username}
				</span>
				<ConfirmForm
					ghost
					action="/logout"
					label={m.auth_logout()}
					title={m.auth_logout_title()}
					description={m.auth_logout_description()}
					confirmLabel={m.auth_logout_confirm()}
				>
					{#snippet icon()}<LogOutIcon />{/snippet}
				</ConfirmForm>
			</div>
			<div class="flex items-center justify-between gap-2 px-2">
				<LocaleSwitch />
				<ThemeToggle />
			</div>
		</Sidebar.Footer>
	</Sidebar.Root>
	<Sidebar.Inset class="min-w-0">
		<div class="flex h-12 items-center gap-2 border-b px-4 md:hidden">
			<Sidebar.Trigger class="size-9" aria-label={m.sidebar_toggle()} />
			<Separator orientation="vertical" class="h-5" />
			<span class="truncate font-semibold" data-testid="brand">{data.appName}</span>
		</div>
		<PageShell>
			{@render children()}
		</PageShell>
	</Sidebar.Inset>
	<JobTray />
	<Toaster theme={data.theme} />
</Sidebar.Provider>
