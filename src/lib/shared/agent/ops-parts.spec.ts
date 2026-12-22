import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ops } from './ops.js';

// ops.ts puts the areas together with spreads: an operation written in two of them would silently
// keep the later one, and a new file nobody lists would offer nothing
it('every operation of every area is in the map, once', async () => {
	const names: string[] = [];
	for (const f of readdirSync('src/lib/shared/agent/ops')) {
		if (f === 'schemas.ts') continue;
		const parts = (await import(`./ops/${f.replace('.ts', '')}.ts`)) as Record<string, object>;
		for (const part of Object.values(parts)) names.push(...Object.keys(part));
	}
	expect(names.sort()).toEqual(Object.keys(ops).sort());
	expect(new Set(names).size).toBe(names.length);
});
