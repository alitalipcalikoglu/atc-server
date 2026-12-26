import { expect, it, vi } from 'vitest';
import { agentAnswers } from './answers.js';

vi.mock('#lib/server/fake.js', () => ({ fake: () => false }));

it('ends when the agent answers, however often it did not', async () => {
	let left = 5;
	const call = vi.fn(() =>
		left-- > 0 ? Promise.reject(new Error('agent socket unavailable')) : Promise.resolve({})
	);
	await agentAnswers({ call } as never, [0, 0]);
	expect(call).toHaveBeenCalledTimes(6);
});
