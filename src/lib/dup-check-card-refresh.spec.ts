import { describe, expect, it } from 'vitest';

type Finding = { rule: string };
// a plain script outside the type-checked sources: loaded by path so svelte-check stays out of it
const script = new URL('../../scripts/dup-check.mjs', import.meta.url).href;
const { checkSource } = (await import(/* @vite-ignore */ script)) as {
	checkSource: (path: string, text: string) => Finding[];
};

const rules = (text: string): string[] =>
	checkSource('src/routes/(app)/x/Tab.svelte', text).map((f) => f.rule);

describe('card-refresh', () => {
	it('fails a card with a record list and no refresh button', () => {
		const card = `<SectionCard title={t}>\n\t<RecordTable items={rows} />\n</SectionCard>`;
		expect(rules(card)).toContain('card-refresh');
	});

	it('passes with a refresh button in its tools, inline or as a named snippet', () => {
		const inline = `<SectionCard title={t}>\n\t{#snippet tools()}\n\t\t<RefreshButton scope="server" />\n\t{/snippet}\n\t<RecordTable items={rows} />\n</SectionCard>`;
		const named = `{#snippet head()}\n\t<RefreshButton scope="server" />\n{/snippet}\n<SectionCard title={t} tools={head}>\n\t<ListRows items={rows} />\n</SectionCard>`;
		expect(rules(inline)).not.toContain('card-refresh');
		expect(rules(named)).not.toContain('card-refresh');
	});

	// audit 2026-12-23: the chart cards had no way to read their measurements again
	it('asks the same of a card that draws measurements', () => {
		const chart = `<SectionCard title={t}>\n\t<MetricChart data={rows} />\n</SectionCard>`;
		const history = `<SectionCard title={t}>\n\t<HistoryCharts shown={h} />\n</SectionCard>`;
		const named = `{#snippet head()}\n\t<RefreshButton onrefresh={again} />\n{/snippet}\n<SectionCard title={t} tools={head}>\n\t<MetricChart data={rows} />\n</SectionCard>`;
		expect(rules(chart)).toContain('card-refresh');
		expect(rules(history)).toContain('card-refresh');
		expect(rules(named)).not.toContain('card-refresh');
	});

	it('leaves cards without a record list alone', () => {
		expect(rules(`<SectionCard title={t}>\n\t<p>x</p>\n</SectionCard>`)).not.toContain(
			'card-refresh'
		);
	});
});
