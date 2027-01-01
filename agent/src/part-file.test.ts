import { beforeEach, expect, it, vi } from 'vitest';

const did = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', () => ({
	open: (path: string) =>
		Promise.resolve({
			sync: () => Promise.resolve(void did.push(`sync ${path}`)),
			close: () => Promise.resolve(void did.push(`close ${path}`))
		}),
	rename: (from: string, to: string) => Promise.resolve(void did.push(`rename ${from} ${to}`))
}));
import { partOf, putInPlace } from './part-file.ts';

beforeEach(() => {
	did.length = 0;
});

// regression: a program that was downloaded got its name before what it holds was on the disk; a power
// cut in the seconds after left an empty file under the name, and no site or app started
it('what the file holds is on the disk before its name is, and the name before it is said', async () => {
	await putInPlace(partOf('/opt/x/caddy'), '/opt/x/caddy');
	expect(did).toEqual([
		'sync /opt/x/caddy.part',
		'close /opt/x/caddy.part',
		'rename /opt/x/caddy.part /opt/x/caddy',
		'sync /opt/x',
		'close /opt/x'
	]);
});
