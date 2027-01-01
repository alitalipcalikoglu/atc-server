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
	it('words a name that is taken, one that is too long, a host nobody knows and a slow answer', () => {
		expect(errText(new AgentError('conflict', '/srv/a.txt: already exists'))).toBe(
			m.agent_error_exists({ name: '/srv/a.txt' })
		);
		expect(errText(new AgentError('conflict', 'not stopped', { reason: 'auto_remove' }))).toBe(
			m.docker_error_auto_remove()
		);
		expect(errText(new AgentError('conflict', 'changed on disk'))).toBe('changed on disk');
		expect(errText(new AgentError('internal', "ENAMETOOLONG: name too long, open 'x'"))).toBe(
			m.agent_error_name_long()
		);
		expect(errText(new Error('cannot resolve yok.test'))).toBe(
			m.network_unknown_name({ host: 'yok.test' })
		);
		expect(errText(new DOMException('aborted due to timeout', 'TimeoutError'))).toBe(
			m.network_timeout()
		);
	});
	it('says why an address could not be reached', () => {
		const err = new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND x.test') });
		expect(errText(err)).toBe(m.network_error({ detail: 'getaddrinfo ENOTFOUND x.test' }));
	});
	// regression: a change whose way back failed too told one of the two reasons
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
