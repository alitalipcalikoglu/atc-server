<script lang="ts">
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveDocker, VolumeSummary } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		volumes,
		active = $bindable(null)
	}: { volumes: readonly VolumeSummary[]; active: ActiveDocker } = $props();
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.docker_volumes_title()}</h2></Card.Title>
		<Card.Description>{m.docker_volumes_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if volumes.length === 0}
			<EmptyState
				icon={HardDriveIcon}
				title={m.docker_volumes_empty_title()}
				description={m.docker_volumes_empty_desc()}
			/>
		{:else}
			<Table.Root aria-label={m.docker_volumes_table()} data-testid="volumes-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_volume()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_mountpoint()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each volumes as v (v.name)}
						<Table.Row data-testid="volume-row" data-name={v.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<span class="font-medium break-all">{v.name}</span>
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
										<StatusBadge
											tone={v.inUse ? 'ok' : 'muted'}
											text={v.inUse ? m.docker_in_use() : m.docker_unused()}
										/>
										<span class="text-sm text-muted-foreground">{v.driver}</span>
									</div>
								</div>
							</Table.Cell>
							<Table.Cell class="hidden font-mono text-sm break-all md:table-cell">
								{v.mountpoint}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<Button
									type="button"
									variant="outline"
									class="tap border-destructive/50 text-destructive hover:text-destructive"
									disabled={v.inUse}
									title={v.inUse ? m.docker_error_volume_in_use() : undefined}
									aria-label={m.docker_volume_remove_label({ name: v.name })}
									onclick={() => (active = { kind: 'removeVolume', volume: v })}
								>
									{m.docker_volume_remove()}
								</Button>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
