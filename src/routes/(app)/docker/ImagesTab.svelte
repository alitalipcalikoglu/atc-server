<script lang="ts">
	import LayersIcon from '@lucide/svelte/icons/layers';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveDocker, ImageSummary } from '#lib/docker.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		images,
		active = $bindable(null)
	}: { images: readonly ImageSummary[]; active: ActiveDocker } = $props();
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.docker_images_title()}</h2></Card.Title>
		<Card.Description>{m.docker_images_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if images.length === 0}
			<EmptyState
				icon={LayersIcon}
				title={m.docker_images_empty_title()}
				description={m.docker_images_empty_desc()}
			/>
		{:else}
			<Table.Root aria-label={m.docker_images_table()} data-testid="images-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.docker_col_image()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.docker_col_size()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.docker_col_created()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.docker_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each images as i (i.id)}
						<Table.Row data-testid="image-row" data-name={i.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<span class="font-medium break-all">
										{i.dangling ? m.docker_image_untagged() : i.name}
									</span>
									<span class="font-mono text-sm text-muted-foreground">{i.id}</span>
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
										<StatusBadge
											tone={i.inUse ? 'ok' : 'muted'}
											text={i.inUse ? m.docker_in_use() : m.docker_unused()}
										/>
										<span class="text-sm text-muted-foreground sm:hidden">
											{formatBytes(i.size)}
										</span>
									</div>
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap sm:table-cell">
								{formatBytes(i.size)}
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap md:table-cell">
								{formatDateTime(i.created)}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<Button
									type="button"
									variant="outline"
									class="tap border-destructive/50 text-destructive hover:text-destructive"
									disabled={i.inUse}
									title={i.inUse ? m.docker_error_image_in_use() : undefined}
									aria-label={m.docker_image_remove_label({ name: i.dangling ? i.id : i.name })}
									onclick={() => (active = { kind: 'removeImage', image: i })}
								>
									{m.docker_image_remove()}
								</Button>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
