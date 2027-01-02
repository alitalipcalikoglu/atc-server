import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLATFORMS } from './index.ts';

// Every package the panel installs shows on the dependencies tab: a feature that installs one
// (the VPN's wireguard-tools was missing) fails here until the package is listed.
const OPS = join(import.meta.dirname, '../ops');
const literalInstalls = readdirSync(OPS)
	.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
	.flatMap((f) =>
		[...readFileSync(join(OPS, f), 'utf8').matchAll(/packages\.install\(\s*\[([^\]]*)\]/g)].flatMap(
			(m) => [...(m[1] ?? '').matchAll(/'([^']+)'/g)].map((n) => n[1] ?? '')
		)
	);

describe.each(PLATFORMS.map((p) => [p.id, p] as const))('%s', (_id, os) => {
	it('lists every package the panel installs as a dependency', () => {
		const listed = new Set(Object.values(os.packageNames).flatMap((n) => n ?? []));
		expect(literalInstalls.length).toBeGreaterThan(0);
		for (const name of [
			...os.vpnPackages,
			...os.wallPackages,
			...os.fail2banPackages,
			...literalInstalls
		])
			expect(listed, name).toContain(name);
	});
});
