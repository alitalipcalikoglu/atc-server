// regression: a refused statement was repeated by the server, and its text went into the audit log
import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { DataError } from './data/types.js';

const state = vi.hoisted(() => ({ audits: [] as unknown[][], fails: new Error() }));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (...said: unknown[]) => state.audits.push(said)
}));
vi.mock('#lib/server/databases/database-actions.js', () => ({
	ownDatabase: () => ({ id: 'shop' })
}));
vi.mock('#lib/server/databases/data-view.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	withData: () => Promise.reject(state.fails)
}));
import { queryAction, removeRowAction, saveRowAction } from './data-actions.js';

afterEach(() => void (state.audits.length = 0));

const event = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		params: { id: 'shop' },
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;

const SECRET = 'ayse@example.com';
const actions = [
	() => queryAction(event({ query: `select '${SECRET}' form`, write: 'false' })),
	() =>
		saveRowAction(event({ object: 'public.customers', values: JSON.stringify({ email: SECRET }) })),
	() => removeRowAction(event({ object: 'public.customers', key: `["${SECRET}"]` }))
];

it.each([
	new DataError(`ERROR: syntax error at LINE 1: select '${SECRET}' form`),
	new SyntaxError(`Unexpected token, "${SECRET}" is not valid JSON`),
	new AgentError('exec_failed', `exec: ${SECRET}`)
])('shows why it failed and records no text of the database: %#', async (fails) => {
	state.fails = fails;
	for (const act of actions) expect(await act()).toMatchObject({ ok: false });
	expect(state.audits.map((a) => a[1])).toEqual([
		'databases.dataQuery.failed',
		'databases.dataInsert.failed',
		'databases.dataRemove.failed'
	]);
	expect(JSON.stringify(state.audits)).not.toContain('ayse');
});

it('gives the person the whole reason', async () => {
	state.fails = new DataError(`duplicate key: ${SECRET}`);
	expect(await actions[1]()).toMatchObject({ error: `duplicate key: ${SECRET}` });
});
