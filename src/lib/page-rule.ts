// Whether a read-only account opens an address, asked by the server's guard and by the links of the
// page alike. The list itself is in access.ts and stays out of the browser.

export type PageRule = {
	/** The tabs a read-only account opens, the first one when the address names none. */
	tabs?: readonly [string, ...string[]];
	/** Query keys that open more of the page than its tabs say; never for a read-only account. */
	closedQuery?: readonly string[];
};

export type Verdict =
	| { ok: true }
	| { ok: false }
	/** The address named no tab, and the page would open one that is closed: this one instead. */
	| { ok: false; tab: string };

export function verdictOf(rule: PageRule | undefined, query: URLSearchParams): Verdict {
	if (!rule || rule.closedQuery?.some((key) => query.has(key))) return { ok: false };
	if (!rule.tabs) return { ok: true };
	const asked = query.get('tab');
	if (asked === null) return { ok: false, tab: rule.tabs[0] };
	return rule.tabs.includes(asked) ? { ok: true } : { ok: false };
}

/** The tabs of a page that such an account sees, in their own order. */
export const tabsOf = <T extends string>(
	rule: PageRule | undefined,
	tabs: readonly T[]
): readonly T[] => (rule ? tabs.filter((t) => !rule.tabs || rule.tabs.includes(t)) : []);
