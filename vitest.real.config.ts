// Real backup and restore against the installed agent, restic and Docker (e2e-real/). Root only, on
// a machine where ATC Server is installed:
//   sudo env PATH="$PATH" npx vitest run --config vitest.real.config.ts
// Kept apart from `test:unit` (vite.config.ts includes src/ and agent/ only) and from Playwright.
import { defineConfig } from 'vitest/config';
import base from './vite.config.ts';

const MINUTES = 60_000;

export default defineConfig({
	plugins: base.plugins,
	test: {
		name: 'real',
		environment: 'node',
		// the apps of the store are tried only when they are named: gigabytes of images each
		include: [
			process.env.ATC_STORE_APPS ? 'e2e-real/**/*.store.spec.ts' : 'e2e-real/**/*.real.spec.ts'
		],
		expect: { requireAssertions: true },
		// one server, one Docker: nothing runs side by side
		fileParallelism: false,
		pool: 'forks',
		// image pulls and restic runs on a cold CI runner
		testTimeout: 20 * MINUTES,
		hookTimeout: 20 * MINUTES,
		teardownTimeout: 5 * MINUTES
	}
});
