<script lang="ts">
	import { mayChange, menuShows } from '#lib/may-change.js';
	import PageShell from '#lib/components/app/PageShell.svelte';
	import { onMount } from 'svelte';
	import { live } from '#lib/live.svelte.js';
	import Brand from '#lib/components/app/Brand.svelte';
	import GlobalLoader from '#lib/components/app/GlobalLoader.svelte';
	import JobTray from '#lib/components/app/JobTray.svelte';
	import { page } from '$app/state';
	import BoxesIcon from '@lucide/svelte/icons/boxes';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import BellIcon from '@lucide/svelte/icons/bell';
	import StoreIcon from '@lucide/svelte/icons/store';
	import ContainerIcon from '@lucide/svelte/icons/container';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import ActivityIcon from '@lucide/svelte/icons/activity';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import LayoutDashboardIcon from '@lucide/svelte/icons/layout-dashboard';
	import SearchIcon from '@lucide/svelte/icons/search';
	import MailIcon from '@lucide/svelte/icons/mail';
	import NetworkIcon from '@lucide/svelte/icons/network';
	import ServerIcon from '@lucide/svelte/icons/server';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import type { Component } from 'svelte';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import MenuAutoClose from '#lib/components/app/MenuAutoClose.svelte';
	import LocaleSwitch from '#lib/components/app/LocaleSwitch.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import ToolButton from '#lib/components/app/ToolButton.svelte';
	import ToolWindows from '#lib/components/app/ToolWindows.svelte';
	import UnsavedGuard from '#lib/components/app/UnsavedGuard.svelte';
	import { toolWindows } from '#lib/tool-windows.svelte.js';
	import ThemeToggle from '#lib/components/app/ThemeToggle.svelte';
	import { deLocalizeHref } from '#lib/paraglide/runtime.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LayoutProps } from './$types';
	import { href } from '#lib/href.js';

	let { data, children }: LayoutProps = $props();

	type NavItem = { label: () => string; icon: Component; path?: string };

	const items: NavItem[] = [
		{ label: m.nav_panel, icon: LayoutDashboardIcon, path: '/' },
		{ label: m.nav_server, icon: ServerIcon, path: '/server' },
		{ label: m.nav_sites, icon: GlobeIcon, path: '/sites' },
		{ label: m.nav_uptime, icon: ActivityIcon, path: '/uptime' },
		{ label: m.nav_apps, icon: BoxesIcon, path: '/apps' },
		{ label: m.nav_docker, icon: ContainerIcon, path: '/docker' },
		{ label: m.nav_store, icon: StoreIcon, path: '/store' },
		{ label: m.nav_databases, icon: DatabaseIcon, path: '/databases' },
		{ label: m.nav_mail, icon: MailIcon, path: '/mail' },
		{ label: m.nav_security, icon: ShieldIcon, path: '/security' },
		{ label: m.nav_backups, icon: HardDriveIcon, path: '/backups' },
		{ label: m.nav_notifications, icon: BellIcon, path: '/notifications' },
		{ label: m.nav_settings, icon: SettingsIcon, path: '/settings' }
	];

	const shown = $derived(items.filter(({ path }) => !path || menuShows(path)));

	const pathname = $derived(deLocalizeHref(page.url.pathname));
	function isActive(path: string): boolean {
		return path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`);
	}

	// one stream of what changes on the server, for every page of the app
	onMount(() => live.start());
</script>

<GlobalLoader />
<Sidebar.Provider>
	<!-- first stop of the keyboard: past the whole menu, straight to the page (WCAG 2.4.1) -->
	<Button
		href="#content"
		variant="secondary"
		data-testid="skip-link"
		class="tap fixed top-2 left-2 z-50 -translate-y-24 focus:translate-y-0"
	>
		{m.skip_to_content()}
	</Button>
	<MenuAutoClose />
	<Sidebar.Root>
		<Sidebar.Header>
			<!-- the panel's name, then the tools that open over any page -->
			<Brand name={data.appName} />
			<div class="flex items-center gap-2 px-2" data-testid="menu-tools">
				{#if mayChange()}
					<ToolButton
						label={m.search_open()}
						title={m.search_open_title()}
						icon={SearchIcon}
						start={() => toolWindows.openSearch()}
						testid="open-search"
					/>
					<ToolButton
						label={m.nav_terminal()}
						icon={SquareTerminalIcon}
						start={() => toolWindows.openTerminal()}
						testid="open-terminal"
					/>
					<ToolButton
						label={m.nav_files()}
						icon={FolderIcon}
						start={() => toolWindows.openFiles()}
						testid="open-files"
					/>
				{/if}
				<ToolButton
					label={m.nav_servers()}
					icon={NetworkIcon}
					start={() => toolWindows.openServers()}
					testid="open-servers"
					look
				/>
			</div>
		</Sidebar.Header>
		<Sidebar.Content role="navigation" aria-label={m.nav_main()}>
			<Sidebar.Group>
				<Sidebar.GroupContent>
					<Sidebar.Menu>
						{#each shown as item (item.label())}
							<Sidebar.MenuItem>
								{#if item.path}
									<Sidebar.MenuButton isActive={isActive(item.path)} class="tap h-9">
										{#snippet child({ props })}
											<a
												{...props}
												href={href(item.path!)}
												aria-current={isActive(item.path!) ? 'page' : undefined}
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
			<!-- who is signed in and the version; below, language and theme, and signing out -->
			<div class="flex min-w-0 items-center justify-between gap-2 px-2">
				<span class="min-w-0 truncate text-sm font-medium" data-testid="current-user">
					{data.username}
				</span>
				<span class="shrink-0 text-xs text-muted-foreground" data-testid="menu-version">
					{m.nav_version({ version: data.panelVersion ?? '' })}
				</span>
			</div>
			<div class="flex min-w-0 items-center justify-between gap-2">
				<div class="flex shrink-0 items-center gap-1">
					<LocaleSwitch />
					<ThemeToggle />
				</div>
				<ConfirmForm
					ghost
					neutral
					action="/logout"
					label={m.auth_logout()}
					title={m.auth_logout_title()}
					description={m.auth_logout_description()}
					confirmLabel={m.auth_logout_confirm()}
				>
					{#snippet icon()}<LogOutIcon />{/snippet}
				</ConfirmForm>
			</div>
		</Sidebar.Footer>
	</Sidebar.Root>
	<Sidebar.Inset class="min-w-0" id="content" tabindex={-1}>
		<div class="flex h-12 items-center gap-2 border-b px-4 md:hidden">
			<Sidebar.Trigger class="size-9" aria-label={m.sidebar_toggle()} />
			<Separator orientation="vertical" class="h-5 data-vertical:self-center" />
			<Brand name={data.appName} icon={false} />
		</div>
		<PageShell>
			{@render children()}
		</PageShell>
	</Sidebar.Inset>
	{#if mayChange()}
		<JobTray />
	{:else}
		{#await import('#lib/components/app/ClosedPages.svelte') then { default: ClosedPages }}
			<ClosedPages />
		{/await}
	{/if}
	<ToolWindows />
	<UnsavedGuard />
</Sidebar.Provider>
