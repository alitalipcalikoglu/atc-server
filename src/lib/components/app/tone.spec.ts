import { expect, it } from 'vitest';
import { diskTone } from './tone.js';

it('warns about a disk at 80 percent and calls 90 a danger', () => {
	expect([79.9, 80, 89.9, 90].map(diskTone)).toEqual(['ok', 'warn', 'warn', 'err']);
});
