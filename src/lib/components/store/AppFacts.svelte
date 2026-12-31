<script lang="ts">
	// How an installed app stands, each thing by itself: "runs" does not say that a visitor reaches it.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import type { Replies } from '#lib/api-replies.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { getJson } from '#lib/get-json.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { StoreFacts } from '#lib/store.js';

	let { open = $bindable(false), stack }: { open?: boolean; stack: string } = $props();
	let facts = $state.raw<StoreFacts | null>(null);
	let failed = $state(false);

	async function load(of: string): Promise<void> {
		facts = null;
		failed = false;
		try {
			const got = await getJson<Replies['store/state']>(`/api/store/${encodeURIComponent(of)}`);
			if (of === stack) facts = got;
		} catch {
			failed = of === stack;
		}
	}
	whenOpened(
		() => open && stack,
		(of) => void load(of)
	);

	type Fact = { label: string; tone: Tone; text: string; at?: string };
	const answer = (label: string, a: StoreFacts['page'], none = ''): Fact =>
		a === null
			? { label, tone: 'muted', text: none }
			: {
					label,
					at: a.at,
					tone: a.ok ? 'ok' : 'err',
					text: a.ok
						? m.store_facts_answers({ status: a.status ?? '' })
						: a.status === null
							? m.store_facts_silent()
							: m.store_facts_error({ status: a.status })
				};
	/** An address: the web server here, its certificate and where its name leads, each by itself. */
	const ofSite = (s: StoreFacts['sites'][number]): Fact[] => [
		answer(m.store_facts_site(), s),
		...(s.trusted === null
			? []
			: [
					{
						label: m.store_facts_cert(),
						at: s.at,
						tone: s.trusted ? ('ok' as const) : ('warn' as const),
						text: s.trusted ? m.store_facts_cert_ok() : m.store_facts_cert_bad()
					}
				]),
		{ label: m.store_facts_dns(), at: s.at, ...leads[s.dns ?? 'unknown'] }
	];
	const leads: Record<string, Pick<Fact, 'tone' | 'text'>> = {
		here: { tone: 'ok', text: m.store_facts_dns_here() },
		elsewhere: { tone: 'info', text: m.store_facts_dns_elsewhere() },
		none: { tone: 'warn', text: m.store_facts_dns_none() },
		unknown: { tone: 'muted', text: m.store_facts_dns_unknown() }
	};
	const health = (f: StoreFacts): Fact => {
		const label = m.store_facts_health();
		if (f.unhealthy)
			return { label, tone: 'err', text: m.store_facts_unhealthy({ n: f.unhealthy }) };
		if (f.starting) return { label, tone: 'info', text: m.store_facts_starting({ n: f.starting }) };
		return f.healthy
			? { label, tone: 'ok', text: m.store_facts_healthy() }
			: { label, tone: 'muted', text: m.store_facts_no_health() };
	};
	const lines = $derived<Fact[]>(
		facts === null
			? []
			: [
					{
						label: m.store_facts_containers(),
						tone: facts.running === 0 ? 'err' : facts.running < facts.meant ? 'warn' : 'ok',
						text: m.store_facts_running({ up: facts.running, all: facts.meant })
					},
					health(facts),
					answer(m.store_facts_page(), facts.page, m.store_facts_no_page()),
					...(facts.sites.length === 0
						? [answer(m.store_facts_site(), null, m.store_facts_no_site())]
						: facts.sites.flatMap(ofSite))
				]
	);
</script>

{#snippet what(f: Fact)}
	<div class="flex min-w-0 flex-col">
		<span>{f.label}</span>
		{#if f.at}<span class="font-mono text-sm wrap-anywhere text-muted-foreground">{f.at}</span>{/if}
	</div>
{/snippet}
{#snippet state(f: Fact)}<StatusBadge tone={f.tone} text={f.text} />{/snippet}

<ViewDialog
	bind:open
	title={m.store_facts_title({ name: stack })}
	description={m.store_facts_desc()}
	testid="store-facts"
>
	{#if failed}
		<Notice tone="warn">{m.store_facts_failed()}</Notice>
	{:else if facts === null}
		<div
			class="flex flex-col gap-2"
			role="status"
			aria-busy="true"
			aria-label={m.store_facts_asking()}
		>
			{#each { length: 4 }, i (i)}<Skeleton class="h-12 w-full" />{/each}
		</div>
	{:else}
		<RecordTable
			label={m.store_facts_title({ name: stack })}
			items={lines}
			rowKey={(f: Fact) => `${f.label} ${f.at ?? ''}`}
			columns={[
				{ label: m.store_facts_what(), main: true, wrap: true, cell: what },
				{ label: m.store_col_state(), cell: state }
			]}
			headless
		/>
	{/if}
</ViewDialog>
