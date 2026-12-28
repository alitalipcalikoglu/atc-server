import { describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { localMail, stopLocalMail } from './local-mail.js';

function server(units: Record<string, string>) {
	const calls: string[] = [];
	const call = (op: string, p: { name: string; action?: string }) => {
		const active = units[p.name];
		if (active === undefined) return Promise.reject(new AgentError('not_found', p.name));
		if (p.action) calls.push(`${p.action} ${p.name}`);
		if (p.action === 'stop') units[p.name] = 'inactive';
		return Promise.resolve({ active: units[p.name], enabled: 'disabled' });
	};
	return { calls, a: { call } as unknown as AgentLike };
}

describe("the server's own mail program", () => {
	it('is found when it runs, whatever else is not installed', async () => {
		const { a } = server({ 'postfix.service': 'active', 'exim4.service': 'inactive' });
		expect(await localMail(a)).toEqual([{ unit: 'postfix.service', name: 'Postfix' }]);
	});

	it('is stopped for good, and the ports are free then', async () => {
		const units = { 'postfix.service': 'active' };
		const { a, calls } = server(units);
		const busy = () => Promise.resolve(units['postfix.service'] === 'active' ? [25] : []);
		expect(await stopLocalMail(busy, a, 0)).toEqual([]);
		expect(calls).toEqual(['disable postfix.service', 'stop postfix.service']);
	});

	it('names the ports another program holds', async () => {
		const { a } = server({ 'postfix.service': 'active' });
		expect(await stopLocalMail(() => Promise.resolve([993]), a, 0)).toEqual([993]);
	});

	it('is not taken for missing when the agent gives no answer', async () => {
		const away = { call: () => Promise.reject(new Error('away')) } as unknown as AgentLike;
		await expect(localMail(away)).rejects.toThrow('away');
	});
});
