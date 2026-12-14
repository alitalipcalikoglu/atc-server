import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const dataDir = resolve('test-results/e2e-data');

// Fresh database per run. Workers re-evaluate this file, so only the main process may wipe it.
if (process.env.TEST_WORKER_INDEX === undefined) {
	rmSync(dataDir, { recursive: true, force: true });
	mkdirSync(dataDir, { recursive: true });
}

export default defineConfig({
	testDir: 'e2e',
	testMatch: '**/*.e2e.ts',
	outputDir: 'test-results/artifacts',
	reporter: [['list']],
	use: {
		baseURL: `http://127.0.0.1:${PORT}`,
		actionTimeout: 10_000,
		navigationTimeout: 15_000,
		trace: 'retain-on-failure'
	},
	webServer: {
		command: 'npm run build && node build',
		url: `http://127.0.0.1:${PORT}/api/health`,
		timeout: 180_000,
		reuseExistingServer: false,
		env: {
			NODE_ENV: 'production',
			PORT: String(PORT),
			HOST: '127.0.0.1',
			ORIGIN: `http://127.0.0.1:${PORT}`,
			DATA_DIR: dataDir,
			APP_KEY: Buffer.alloc(32, 42).toString('base64'),
			SESSION_SECURE: 'false',
			LOG_LEVEL: 'warn',
			AGENT_SOCKET: resolve(dataDir, 'agent.sock')
		}
	},
	projects: [
		{
			name: 'desktop',
			use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }
		},
		{
			// Pixel 7 is a Chromium device (390 px wide class); no WebKit needed.
			name: 'phone',
			use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } }
		}
	]
});
