// Slow measurements kept out of `test:unit`: `npm run test:perf`. Each test prints its numbers;
// docs/research/eszamanlilik-raporu.md keeps the ones recorded.
import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		name: 'perf',
		environment: 'node',
		include: ['agent/src/**/*.perf.ts'],
		expect: { requireAssertions: true },
		fileParallelism: false,
		pool: 'forks',
		execArgv: ['--expose-gc'],
		testTimeout: 10 * 60_000,
		hookTimeout: 10 * 60_000
	}
});
