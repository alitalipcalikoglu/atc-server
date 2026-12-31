// regression: no test loaded the editor's read and save; what a save sends to the agent, and
// what it answers when the file changed meanwhile, was only seen through the browser's stand-in.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { AgentError } from '#lib/shared/agent/protocol.js';

type State = {
	calls: { op: string; params: Record<string, unknown> }[];
	/** What the agent answers next: a result, or the error it throws. */
	answer: { result: unknown } | { error: Error };
	audits: { action: string; target: string; detail: unknown }[];
};
const state = vi.hoisted((): State => ({ calls: [], answer: { result: null }, audits: [] }));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, target: string, detail: unknown) =>
		state.audits.push({ action, target, detail })
}));
vi.mock('#lib/server/host/files-view.js', () => ({ invalidateListings: () => undefined }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string, params: Record<string, unknown>) => {
			state.calls.push({ op, params });
			return 'error' in state.answer
				? Promise.reject(state.answer.error)
				: Promise.resolve(state.answer.result);
		}
	}
}));

import { claimPaths } from '#lib/server/apps/path-claims.js';
import { readForEdit, saveFileAction } from './file-edit.js';
import * as m from '#lib/paraglide/messages.js';

const save = (fields: Record<string, string>) =>
	saveFileAction({
		locals: { user: { username: 'admin' } },
		request: new Request('http://x/files', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent);
const file = (o: object) => ({
	size: 5,
	mtime: '2026-12-25T00:00:00.000Z',
	version: 'v1',
	binary: false,
	truncated: false,
	content: 'hello',
	...o
});

beforeEach(() => {
	state.calls = [];
	state.audits = [];
	state.answer = { result: null };
});

// regression: a file saved into a folder while it was put back from a backup was gone after it
it('saves nothing into a folder that is being restored', async () => {
	const release = claimPaths(['/srv/apps/shop'], 'still');
	const fields = { path: '/srv/apps/shop/a.txt', content: 'x', expectedMtime: '' };
	expect(await save(fields)).toMatchObject({ ok: false });
	expect(state.calls.map((c) => c.op)).not.toContain('fs.write');
	release();
	state.answer = { result: { size: 1, mtime: '', version: 'v2' } };
	expect(await save(fields)).toMatchObject({ ok: true });
	expect(state.calls.at(-1)?.op).toBe('fs.write');
});

describe('reading a file for the editor', () => {
	it('gives the text with the version the save compares', async () => {
		state.answer = { result: file({}) };
		expect(await readForEdit('/etc/hostname')).toMatchObject({
			path: '/etc/hostname',
			state: 'text',
			content: 'hello',
			version: 'v1',
			loadError: null
		});
		expect(state.calls[0]).toMatchObject({ op: 'fs.read', params: { path: '/etc/hostname' } });
	});

	it('tells a picture, another binary file and a file too large apart, and hands over no content', async () => {
		state.answer = { result: file({ binary: true, content: '' }) };
		expect((await readForEdit('/srv/logo.png')).state).toBe('image');
		expect((await readForEdit('/srv/app.bin')).state).toBe('binary');
		state.answer = { result: file({ truncated: true, content: 'he' }) };
		const large = await readForEdit('/var/log/syslog');
		expect([large.state, large.content]).toEqual(['too_large', '']);
	});

	// regression: a file in Windows-1254 was shown and saved as UTF-8, every Turkish letter lost
	it('does not open text in another encoding for editing', async () => {
		state.answer = { result: file({ lossy: true, content: 'ba\ufffdl\ufffdk' }) };
		const other = await readForEdit('/srv/old/config.php');
		expect([other.state, other.content]).toEqual(['encoding', '']);
	});

	it('asks nothing for a path that is none, says what the agent refused, and marks an agent that is away', async () => {
		expect(await readForEdit('etc/passwd')).toMatchObject({
			path: '/',
			loadError: m.files_error_invalid()
		});
		expect(await readForEdit(null)).toMatchObject({ loadError: m.files_error_invalid() });
		expect(state.calls).toEqual([]);
		state.answer = { error: new AgentError('not_found', 'no such file') };
		expect(await readForEdit('/etc/none')).toMatchObject({ loadError: 'no such file' });
		state.answer = { error: new Error('connect ENOENT') };
		expect(await readForEdit('/etc/hostname')).toMatchObject({ agentDown: true, loadError: null });
	});
});

describe('saving from the editor', () => {
	const fields = { path: '/etc/motd', content: 'merhaba', expectedMtime: 'm1' };

	it('writes only over the version it read, and writes who saved', async () => {
		state.answer = { result: { size: 7, mtime: 'm2', version: 'v2' } };
		expect(await save({ ...fields, expectedVersion: 'v1' })).toEqual({
			kind: 'save',
			ok: true,
			size: 7,
			mtime: 'm2',
			version: 'v2'
		});
		expect(state.calls[0]?.params).toEqual({
			path: '/etc/motd',
			content: 'merhaba',
			encoding: 'utf8',
			createOnly: false,
			expectedVersion: 'v1'
		});
		expect(state.audits).toEqual([
			{ action: 'files.write', target: '/etc/motd', detail: { size: 7, forced: false } }
		]);
	});

	it('compares the time for an agent that gives no version, and nothing when told to write over', async () => {
		state.answer = { result: { size: 7, mtime: 'm2' } };
		await save(fields);
		expect(state.calls[0]?.params).toMatchObject({ expectedMtime: 'm1' });
		expect(state.calls[0]?.params).not.toHaveProperty('expectedVersion');
		await save({ ...fields, expectedVersion: 'v1', force: '1' });
		expect(state.calls[1]?.params).not.toHaveProperty('expectedVersion');
		expect(state.calls[1]?.params).not.toHaveProperty('expectedMtime');
		expect(state.audits[1]?.detail).toEqual({ size: 7, forced: true });
	});

	it('a file changed meanwhile is a conflict the editor can ask about; the try is written down', async () => {
		state.answer = { error: new AgentError('conflict', 'changed on disk') };
		expect(await save(fields)).toMatchObject({
			kind: 'save',
			ok: false,
			conflict: true,
			reason: 'conflict',
			error: m.files_edit_conflict()
		});
		state.answer = { error: new AgentError('forbidden', 'read-only file system') };
		const refused = await save(fields);
		expect(refused).toMatchObject({ kind: 'save', ok: false });
		expect(refused).not.toHaveProperty('conflict');
		expect((refused as { error: string }).error).toContain('read-only file system');
		expect(state.audits.map((a) => a.action)).toEqual(['files.write.failed', 'files.write.failed']);
	});

	it('refuses a path that is none and a field the form does not have, and asks the agent nothing', async () => {
		for (const bad of [{ ...fields, path: 'motd' }, { ...fields, owner: 'root' }, { path: '/x' }])
			expect(await save(bad as Record<string, string>)).toEqual({
				kind: 'save',
				ok: false,
				error: m.files_error_invalid()
			});
		expect(state.calls).toEqual([]);
		expect(state.audits).toEqual([]);
	});
});
