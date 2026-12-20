// Slow measurements kept out of `test:unit`: `npm run test:perf`. Each test prints its numbers;
// docs/research/eszamanlilik-raporu.md keeps the ones recorded.
import { defineConfig } from 'vitest/config';

const shared = {
	environment: 'node' as const,
	expect: { requireAssertions: true },
	fileParallelism: false,
	pool: 'forks' as const,
	execArgv: ['--expose-gc'],
	testTimeout: 10 * 60_000,
	hookTimeout: 10 * 60_000
};

export default defineConfig({
	test: {
		projects: [
			{ test: { ...shared, name: 'perf-agent', include: ['agent/src/**/*.perf.ts'] } },
			// panel code needs SvelteKit's modules ($app/env…): the app's own Vite config
			{
				extends: './vite.config.ts',
				test: { ...shared, name: 'perf-server', include: ['src/**/*.perf.ts'] }
			}
		]
	}
});
