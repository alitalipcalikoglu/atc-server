import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.js', () => ({ config: { LOG_LEVEL: 'silent' } }));

import type { AgentLike } from '#lib/server/agent/client.js';
import { deleteFirewallRule } from './security.js';

// the VPN rewrote its rules between the page reading the list and the click: the rule number the
// page had pointed at another rule, and that one was deleted
describe('firewall rule delete', () => {
	it('deletes the rule that reads alike now, whatever its number became', async () => {
		const rules = [
			{ num: 1, action: 'ALLOW IN', to: '51820/udp', from: 'Anywhere' },
			{ num: 2, action: 'ALLOW IN', to: '22/tcp', from: 'Anywhere' },
			{ num: 3, action: 'ALLOW IN', to: '8080/tcp', from: '10.0.0.0/8' }
		];
		const deleted: number[] = [];
		const agent = {
			call: (op: string, params: { num?: number }) => {
				if (op === 'firewall.status') return Promise.resolve({ active: true, rules });
				deleted.push(params.num!);
				return Promise.resolve({ ok: true });
			}
		} as unknown as AgentLike;
		// the page saw 8080 as rule 2; it is rule 3 now
		expect(
			await deleteFirewallRule(
				{ action: 'ALLOW IN', to: '8080/tcp', from: '10.0.0.0/8' },
				{ agent }
			)
		).toBe(true);
		expect(deleted).toEqual([3]);
		expect(
			await deleteFirewallRule({ action: 'ALLOW IN', to: '9999/tcp', from: 'Anywhere' }, { agent })
		).toBe(false);
		expect(deleted).toEqual([3]);
	});
});
