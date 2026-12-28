<script lang="ts">
	// The way to a folder: links on a page (`href`), buttons in a window (`onpick`); the last one is
	// where you are.
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';

	type Crumb = { name: string; path: string };
	type Props = { crumbs: Crumb[] } & (
		| { href: (path: string) => string; onpick?: never }
		| { onpick: (path: string) => void; href?: never }
	);
	let { crumbs, href, onpick }: Props = $props();
</script>

<Breadcrumb.Root>
	<Breadcrumb.List>
		{#each crumbs as crumb, i (crumb.path)}
			{#if i > 0}<Breadcrumb.Separator />{/if}
			<Breadcrumb.Item>
				{#if i === crumbs.length - 1}
					<Breadcrumb.Page class="tap inline-flex items-center wrap-anywhere">
						{crumb.name}
					</Breadcrumb.Page>
				{:else if href}
					<Breadcrumb.Link
						class="tap inline-flex items-center wrap-anywhere"
						href={href(crumb.path)}
					>
						{crumb.name}
					</Breadcrumb.Link>
				{:else}
					<button
						type="button"
						class="tap inline-flex items-center wrap-anywhere hover:text-foreground"
						onclick={() => onpick?.(crumb.path)}
					>
						{crumb.name}
					</button>
				{/if}
			</Breadcrumb.Item>
		{/each}
	</Breadcrumb.List>
</Breadcrumb.Root>
