// audit 2026-12-23: nothing checked that every operation of the table has a handler in the agent
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ops } from '../../../src/lib/shared/agent/ops.ts';
import { getOp } from './registry.ts';
import './all.ts';

describe('the operations the agent registers', () => {
	it('has a handler for every operation of the table', () => {
		// `agent.cancel` is answered by the server itself, before the table is looked at
		const missing = Object.keys(ops).filter(
			(name) => name !== 'agent.cancel' && !getOp(name as keyof typeof ops)
		);
		expect(missing).toEqual([]);
	});

	it('loads every file that registers one', () => {
		const dir = new URL('.', import.meta.url);
		const listed = readFileSync(new URL('all.ts', dir), 'utf8');
		const left = readdirSync(dir)
			.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'all.ts')
			.filter((f) => /^defineOp\(/m.test(readFileSync(new URL(f, dir), 'utf8')))
			.filter((f) => !listed.includes(`import './${f}';`));
		expect(left).toEqual([]);
	});
});
