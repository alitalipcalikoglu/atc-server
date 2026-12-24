import { describe, expect, it } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { errText } from './error-text.js';

// review (whole-project analysis): the agent's and the network's English words reached the page
describe('errText', () => {
	it('words what the agent refused in the language of the page and keeps the detail', () => {
		expect(errText(new AgentError('not_found', '/srv/x: not found'))).toBe(
			m.agent_error_not_found({ detail: '/srv/x: not found' })
		);
		expect(errText(new AgentError('timeout', 'agent op fs.list timed out'))).toBe(
			m.agent_error_timeout()
		);
		expect(errText(new AgentError('internal', 'agent connection closed'))).toBe(
			m.agent_error_unreachable()
		);
	});
	it('leaves the output of a tool and the panel’s own reasons alone', () => {
		expect(errText(new AgentError('exec_failed', 'E: no such package'))).toBe('E: no such package');
		expect(errText(new Error('Bu ad kullanılıyor.'))).toBe('Bu ad kullanılıyor.');
	});
	it('says why an address could not be reached', () => {
		const err = new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND x.test') });
		expect(errText(err)).toBe(m.network_error({ detail: 'getaddrinfo ENOTFOUND x.test' }));
	});
	// audit 2026-12-23: a change whose way back failed too told one of the two reasons
	it('says what could not be put back after a failed change, in a sentence of its own', () => {
		const err = new AgentError(
			'exec_failed',
			'network create failed; and not put back: the network web, which is gone (pool overlaps)',
			{ notUndone: [{ what: 'the network web, which is gone', error: 'pool overlaps' }] }
		);
		expect(errText(err)).toBe(
			m.agent_error_not_undone({
				detail: 'network create failed',
				left: 'the network web, which is gone (pool overlaps)'
			})
		);
	});
});
