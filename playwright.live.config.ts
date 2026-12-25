import { defineConfig, devices } from '@playwright/test';

// Live smoke against an installed server (no web server, no fixtures):
//   LIVE_URL=http://10.211.55.6 [LIVE_SETUP_TOKEN=...] [PW_WS=ws://mac:3901/] npx playwright test -c playwright.live.config.ts
const remoteWs = process.env.PW_WS;

export default defineConfig({
	testDir: 'e2e-live',
	testMatch: '**/*.live.ts',
	outputDir: 'test-results/live-artifacts',
	reporter: [['list']],
	workers: 1,
	timeout: 120_000,
	use: {
		baseURL: process.env.LIVE_URL ?? 'http://127.0.0.1:3900',
		...(remoteWs ? { connectOptions: { wsEndpoint: remoteWs, timeout: 30_000 } } : {}),
		actionTimeout: 15_000,
		navigationTimeout: 20_000,
		trace: 'retain-on-failure'
	},
	projects: [
		{
			name: 'desktop',
			use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }
		},
		{ name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } }
	]
});
