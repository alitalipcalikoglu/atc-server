import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	rules: null as string | null,
	caddy: (): Promise<string[]> => Promise.resolve([]),
	applied: 0,
	/** Loads asked for after a change was taken back. */
	again: 0,
	audits: [] as string[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string) => state.audits.push(action)
}));
vi.mock('#lib/server/apps/apps.js', () => ({ listApps: () => [] }));
vi.mock('#lib/server/sites/sites.js', () => ({
	getSite: (id: string) =>
		id === 'shop' ? { id, rules: state.rules, domains: '["shop.test"]' } : undefined,
	parseDomains: () => ['shop.test']
}));
vi.mock('#lib/server/caddy/load.js', () => ({
	applyCaddy: () => {
		state.applied++;
		return state.caddy();
	},
	caddyAfterUndo: () => void state.again++
}));
vi.mock('#lib/server/sites/site-rules.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/sites/site-rules.js')>()),
	saveSiteRules: (_id: string, rules: unknown) => {
		state.rules = JSON.stringify(rules);
	},
	putRulesBack: (_id: string, stored: string | null) => {
		state.rules = stored;
	}
}));

const { siteRulesActions } = await import('./site-rules-actions.js');
const { EMPTY_RULES } = await import('#lib/server/caddy/site-schema.js');
const actions = siteRulesActions();

const post = (fields: Record<string, string>) =>
	({
		params: { id: 'shop' },
		request: new Request('https://panel.test/sites/shop', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		locals: { user: { username: 'admin' } },
		getClientAddress: () => '203.0.113.9'
	}) as unknown as Parameters<typeof actions.rulesReset>[0];

const DAMAGED = JSON.stringify({ auth: { user: 'bob', hash: 'x' }, allow: 'everyone' });

beforeEach(() => {
	state.rules = DAMAGED;
	state.caddy = () => Promise.resolve([]);
	state.applied = 0;
	state.again = 0;
	state.audits = [];
});

// regression: a rule saved for a site whose rules could not be read began from "no rules" and
// wrote over what was stored: the password and the address list were gone for good
it('takes the password of a site only when its repetition is the same', async () => {
	const answer = await actions.rulesAuth(
		post({ user: 'bob', password: 'a long password', confirm: 'a long passwort' })
	);
	expect(answer).toMatchObject({ ok: false });
	expect((answer as { fieldErrors: object }).fieldErrors).toHaveProperty('confirm');
	expect(state.applied).toBe(0);
});

describe('the rules of a site that cannot be read', () => {
	it('are never written over by a rule that is saved', async () => {
		for (const save of [
			() => actions.rulesAllow(post({ allow: '10.0.0.0/8' })),
			() => actions.rulesAuthClear(post({})),
			() => actions.rulesPaths(post({ paths: '/api 10.0.0.5:80' })),
			() => actions.rulesHeaders(post({ headers: 'X-A: b' }))
		]) {
			const answer = await save();
			expect(answer).toMatchObject({ ok: false });
			expect((answer as { error: string }).error).toMatch(/okunamıyor|cannot be read/);
		}
		expect(state.rules).toBe(DAMAGED);
		expect(state.applied).toBe(0);
		expect(state.audits).toEqual([]);
	});

	it('are removed only when asked to, and the site opens without rules', async () => {
		expect(await actions.rulesReset(post({}))).toEqual({ kind: 'reset', ok: true });
		expect(state.rules).toBe(JSON.stringify(EMPTY_RULES));
		expect(state.applied).toBe(1);
		expect(state.audits).toEqual(['sites.rules.reset']);
		// rules that can be read are changed one by one, never thrown away at once
		state.rules = JSON.stringify({ ...EMPTY_RULES, allow: ['10.0.0.0/8'] });
		expect(await actions.rulesReset(post({}))).toMatchObject({ kind: 'reset', ok: false });
		expect((JSON.parse(state.rules) as { allow: string[] }).allow).toEqual(['10.0.0.0/8']);
		expect(state.applied).toBe(1);
	});

	it('stay as they were when Caddy refuses the reset', async () => {
		state.caddy = () => Promise.reject(new Error('caddy says no'));
		const answer = await actions.rulesReset(post({}));
		expect(answer).toMatchObject({ kind: 'reset', ok: false });
		expect(state.rules).toBe(DAMAGED);
		expect(state.audits).toEqual(['sites.rules.reset.failed']);
		// no stray field starts it
		state.caddy = () => Promise.resolve([]);
		expect(await actions.rulesReset(post({ extra: '1' }))).toMatchObject({ ok: false });
		expect(state.rules).toBe(DAMAGED);
	});
});

// regression: a second rule saved while the first waited for Caddy was lost when the first
// was refused, or kept the refused rule inside what it had read
describe('two rules of a site saved one after the other', () => {
	it('wait for each other: a refused one takes nothing of the next with it', async () => {
		state.rules = JSON.stringify(EMPTY_RULES);
		let refuse: (e: Error) => void = () => undefined;
		let first = true;
		state.caddy = () =>
			first
				? new Promise<string[]>((_done, no) => {
						first = false;
						refuse = no;
					})
				: Promise.resolve([]);
		const one = actions.rulesAllow(post({ allow: '10.0.0.0/8' }));
		const two = actions.rulesHeaders(post({ headers: 'X-A: b' }));
		await new Promise((r) => setTimeout(r, 10));
		// the second has not read or written anything yet
		expect(state.applied).toBe(1);
		refuse(new Error('caddy says no'));
		expect(await one).toMatchObject({ ok: false });
		expect(await two).toMatchObject({ ok: true });
		const stored = JSON.parse(state.rules) as { allow: string[]; headers: unknown[] };
		expect(stored.allow).toEqual([]);
		expect(stored.headers).toEqual([{ name: 'X-A', value: 'b' }]);
	});

	// regression: the reset took no turn, and its way back undid what came after it
	it('a refused reset takes nothing of the next with it either', async () => {
		state.rules = DAMAGED;
		let refuse: (e: Error) => void = () => undefined;
		state.caddy = () => new Promise<string[]>((_done, no) => (refuse = no));
		const reset = actions.rulesReset(post({}));
		await vi.waitFor(() => expect(state.applied).toBe(1));
		const next = actions.rulesAllow(post({ allow: '10.0.0.0/8' }));
		await new Promise((r) => setTimeout(r, 10));
		expect(state.applied).toBe(1);
		refuse(new Error('caddy says no'));
		expect(await reset).toMatchObject({ ok: false });
		// the rules are as unreadable as they were: the next one says so and writes nothing
		expect(await next).toMatchObject({ ok: false });
		expect(state.rules).toBe(DAMAGED);
	});
});
