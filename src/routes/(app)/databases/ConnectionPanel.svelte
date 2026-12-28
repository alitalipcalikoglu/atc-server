<script lang="ts">
	import EyeIcon from '@lucide/svelte/icons/eye';
	import EyeOffIcon from '@lucide/svelte/icons/eye-off';
	import { Button } from '#lib/components/ui/button/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import { MASK, maskUrl, type ConnectionInfo as Info } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		info,
		revealed = $bindable(false),
		toggle = true
	}: { info: Info; revealed?: boolean; toggle?: boolean } = $props();

	const rows = $derived(
		[
			{ key: 'host', label: m.db_conn_host(), value: info.dockerHost, copy: info.dockerHost },
			{
				key: 'port',
				label: m.db_conn_port(),
				value: String(info.dockerPort),
				copy: String(info.dockerPort)
			},
			{
				key: 'host-port',
				label: m.db_conn_host_port(),
				value: info.hostPort ? `127.0.0.1:${info.hostPort}` : m.db_port_docker_only(),
				copy: info.hostPort ? `127.0.0.1:${info.hostPort}` : null
			},
			info.user
				? { key: 'user', label: m.db_conn_user(), value: info.user, copy: info.user }
				: null,
			info.dbName
				? { key: 'db', label: m.db_conn_db(), value: info.dbName, copy: info.dbName }
				: null,
			{
				key: 'password',
				label: m.db_conn_password(),
				value: revealed ? info.password : MASK,
				copy: info.password
			},
			info.urlHost
				? {
						key: 'url-host',
						label: m.db_conn_url_host(),
						value: revealed ? info.urlHost : maskUrl(info.urlHost, info.password),
						copy: info.urlHost
					}
				: null,
			{
				key: 'url-docker',
				label: m.db_conn_url_docker(),
				value: revealed ? info.urlDocker : maskUrl(info.urlDocker, info.password),
				copy: info.urlDocker
			}
		].filter((r) => r !== null)
	);
</script>

<div class="flex min-w-0 flex-col gap-4" data-testid="connection-info">
	<dl class="divide-y">
		{#each rows as r (r.key)}
			<!-- a group of a definition list holds nothing but its dt and dd -->
			<div class="min-w-0 py-2.5">
				<dt class="text-sm text-muted-foreground">{r.label}</dt>
				<dd class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1">
					<span
						class="min-w-0 flex-1 basis-56 font-mono text-sm font-medium wrap-anywhere"
						data-testid="conn-{r.key}"
					>
						{r.value}
					</span>
					{#if r.copy}
						<CopyButton value={r.copy} label={r.label} />
					{/if}
				</dd>
			</div>
		{/each}
	</dl>
	{#if toggle}
		<div>
			<Button
				type="button"
				variant="secondary"
				class="tap"
				aria-pressed={revealed}
				onclick={() => (revealed = !revealed)}
			>
				{#if revealed}
					<EyeOffIcon />{m.db_conn_hide()}
				{:else}
					<EyeIcon />{m.db_conn_show()}
				{/if}
			</Button>
		</div>
	{/if}
</div>
