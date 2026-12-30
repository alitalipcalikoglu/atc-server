// regression: a token could only be replaced. Rid of it, one had to stop the sending, and the place
// where it stood was lost
import type { RequestEvent } from '@sveltejs/kit';
import { beforeEach, expect, it, vi } from 'vitest';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import * as m from '#lib/paraglide/messages.js';
import { setSetting } from '#lib/server/settings.js';

const state = vi.hoisted(() => ({ db: null as Db | null, started: [] as unknown[] }));
vi.mock('#lib/server/db/index.js', async (original) => ({
	...(await original<object>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/auth/guard.js', async (original) => ({
	...(await original<object>()),
	requireSudo: () => undefined
}));
vi.mock('./audit-export.js', async (original) => ({
	...(await original<object>()),
	startExport: (x: unknown) => (state.started.push(x), Promise.resolve())
}));
const { auditExportDropToken } = await import('./audit-export-actions.js');

const event = {
	locals: { user: { id: 1, username: 'admin' } },
	getClientAddress: () => '127.0.0.1'
} as unknown as RequestEvent;
const target = {
	...{ kind: 'https' as const, url: 'https://logs.example.com/in', host: '', port: 0 },
	...{ tls: true, allowPrivate: false, ca: null }
};
beforeEach(() => {
	state.db = testDb();
	state.started = [];
});

it('takes the token away and leaves the target as it is', async () => {
	setSetting('audit_export', { ...target, tokenEnc: 'v1:x', rev: 'a' }, state.db!);
	await auditExportDropToken(event);
	expect(state.started).toEqual([expect.objectContaining({ ...target, tokenEnc: null })]);
});

it('says so when there is none', async () => {
	setSetting('audit_export', { ...target, tokenEnc: null, rev: 'a' }, state.db!);
	expect(JSON.stringify(await auditExportDropToken(event))).toContain(m.audit_export_no_token());
	expect(state.started).toEqual([]);
});
