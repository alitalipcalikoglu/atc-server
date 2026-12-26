// audit 2026-12-23: the REST API and the panel's own endpoints answered a busy server, a job in
// the way and an agent that is down all alike: 400, 404 or 500
import { describe, expect, it, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';
import { AgentError } from '#lib/shared/agent/protocol.js';

const audited = vi.hoisted(() => ({ lines: [] as unknown[][] }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (...line: unknown[]) => void audited.lines.push(line)
}));
vi.mock('#lib/server/db/index.js', () => ({ getDb: () => ({}) }));

const { agentFailure, FAILURE_STATUS, failureHeaders, failureReason, isAgentDown } =
	await import('./failure.js');
const { BusyError } = await import('./busy.js');
const { JobConflictError } = await import('./jobs.js');
const { auditedApi } = await import('./action-kit.js');

const down = new AgentError('internal', 'agent connection closed', { unreachable: true });
const statusOf = (err: unknown, fallback?: number): number => {
	try {
		agentFailure(err, undefined, fallback);
	} catch (thrown) {
		return isHttpError(thrown) ? thrown.status : -1;
	}
	return 0;
};

describe('what kind of failure an error is', () => {
	it('is read from the error, never from its text', () => {
		expect(failureReason(new BusyError('busy'))).toBe('busy');
		expect(failureReason(new AgentError('busy', 'too much waits'))).toBe('busy');
		expect(failureReason(new JobConflictError('deploy', 'j1'))).toBe('conflict');
		expect(failureReason(new AgentError('conflict', 'in the way'))).toBe('conflict');
		expect(failureReason(down)).toBe('unreachable');
		expect(failureReason(new AgentError('timeout', 'late'))).toBe('timeout');
		expect(failureReason(new AgentError('not_found', 'gone'))).toBe('not_found');
		// a text that only sounds like it is nothing
		expect(failureReason(new Error('agent connection closed'))).toBeNull();
		expect(failureReason(new AgentError('internal', 'agent connection closed'))).toBeNull();
		expect(isAgentDown(down)).toBe(true);
	});

	it('has the status the caller acts on, and says when to ask a busy server again', () => {
		expect(FAILURE_STATUS).toEqual({
			busy: 503,
			conflict: 409,
			unreachable: 502,
			timeout: 504,
			not_found: 404
		});
		expect(failureHeaders('busy')).toEqual({ 'Retry-After': '5' });
		expect(failureHeaders('conflict')).toEqual({});
	});

	it('ends an endpoint of the panel with that status, and lets a busy error through to the hook', () => {
		expect(statusOf(new AgentError('not_found', 'gone'))).toBe(404);
		expect(statusOf(new AgentError('conflict', 'x'))).toBe(409);
		expect(statusOf(down)).toBe(502);
		expect(statusOf(new AgentError('timeout', 'x'))).toBe(504);
		expect(statusOf(new AgentError('exec_failed', 'x'))).toBe(502);
		expect(statusOf(new AgentError('bad_request', 'x'), 400)).toBe(400);
		const busy = new AgentError('busy', 'x');
		expect(() => agentFailure(busy)).toThrow(busy);
	});
});

// audit 2026-12-23: the Docker, version and file endpoints answered with the agent's own words
describe('what a failed endpoint says', () => {
	const said = (err: unknown, message?: string): string => {
		try {
			agentFailure(err, message);
		} catch (thrown) {
			return isHttpError(thrown) ? thrown.body.message : '';
		}
		return '';
	};

	it('is a sentence in the reader’s language, not the words meant for the log', () => {
		const text = said(new AgentError('timeout', 'op fs.list timed out after 15000 ms'));
		expect(text).not.toContain('timed out');
		expect(text.length).toBeGreaterThan(10);
		expect(said(down)).not.toBe('agent connection closed');
		// a reason the endpoint worded itself is said as it is
		expect(said(down, 'Birim oluşturulamadı')).toBe('Birim oluşturulamadı');
	});
});

// audit 2026-12-23: a change through an endpoint that failed left no line in the audit log
describe('a change made through an endpoint', () => {
	const event = {
		locals: { user: { username: 'admin' } },
		getClientAddress: () => '10.0.0.9'
	} as never;

	it('is written down when it worked and when it failed, and the error goes on', async () => {
		audited.lines.length = 0;
		expect(
			await auditedApi(event, 'files.upload', '/srv/a', () =>
				Promise.resolve({ answer: 7, detail: { size: 7 } })
			)
		).toBe(7);
		const failed = new AgentError('no_space', 'the disk is full');
		await expect(
			auditedApi(event, 'files.upload', '/srv/a', () => Promise.reject(failed))
		).rejects.toBe(failed);
		expect(audited.lines.map((l) => l.slice(0, 4))).toEqual([
			['admin', 'files.upload', '/srv/a', { size: 7 }],
			['admin', 'files.upload.failed', '/srv/a', { error: 'the disk is full' }]
		]);
	});
});
