import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { PROJECTS, shardOf } from './scripts/lib/e2e-shards.mjs';

/** What the phone project runs: the layout suites by file name, the rest by the `@phone` tag. */
const PHONE_TESTS =
	/layout\.e2e|sweep(-\w+)?\.e2e|header-standard\.e2e|notifications\.e2e|vpn\.e2e|@phone/;
/** The same, and the installable app, in WebKit. */
const WEBKIT_TESTS =
	/layout\.e2e|sweep(-\w+)?\.e2e|pwa\.e2e|header-standard\.e2e|notifications\.e2e|vpn\.e2e|@phone/;

const PORT = Number(process.env.PW_PORT ?? 4173);
const dataDir = resolve('test-results/e2e-data');

// Remote mode: PW_WS=ws://<mac>:3901/ runs the suite in a Playwright browser server on another machine
// (real macOS Safari/Chrome). The web server then binds all interfaces and PW_HOST is this VM's address.
const remoteWs = process.env.PW_WS;
const webkit = !!process.env.PW_WEBKIT && !remoteWs;
// E2E_SHARD=2/8 (CI): one part of the files, dealt by the time they take (scripts/lib/e2e-shards.mjs)
const shard = shardOf(
	process.env.E2E_SHARD,
	JSON.parse(
		readFileSync(webkit ? 'e2e/durations-webkit.json' : 'e2e/durations.json', 'utf8')
	) as Record<string, number>,
	readdirSync('e2e').filter((f) => f.endsWith('.e2e.ts')),
	webkit ? ['phone'] : PROJECTS
);
/** The files a project runs in this part; a project with none of them matches nothing. */
const filesOf = (project: 'desktop' | 'phone') =>
	shard
		? { testMatch: shard[project].length ? shard[project].map((f) => `**/${f}`) : 'no file' }
		: {};

const publicHost = process.env.PW_HOST ?? '127.0.0.1';
const bindHost = remoteWs ? '0.0.0.0' : '127.0.0.1';
const baseURL = `http://${publicHost}:${PORT}`;

// Fresh database per run. Workers re-evaluate this file, so only the main process may wipe it.
if (process.env.TEST_WORKER_INDEX === undefined) {
	rmSync(dataDir, { recursive: true, force: true });
	mkdirSync(dataDir, { recursive: true });
}

export default defineConfig({
	testDir: 'e2e',
	testMatch: '**/*.e2e.ts',
	// Every suite shares one fake server (one test database, one restic repository, one pm2 list,
	// the installed Node versions): run in parallel, a suite counts another's objects. One worker,
	// whatever the core count (Playwright's default grew to two on a 4-core machine).
	workers: 1,
	// the longest flows take 25 s in WebKit on a CI machine: with 30 s a slow one of those failed them
	timeout: webkit ? 60_000 : 30_000,
	outputDir: 'test-results/artifacts',
	globalSetup: './e2e/global-setup.ts',
	globalTeardown: './e2e/global-teardown.ts',
	reporter: [['list']],
	use: {
		baseURL,
		// the panel opens in the language of the browser; the suites read the Turkish texts
		locale: 'tr-TR',
		storageState: 'test-results/e2e-data/state.json',
		...(remoteWs ? { connectOptions: { wsEndpoint: remoteWs, timeout: 30_000 } } : {}),
		actionTimeout: 10_000,
		navigationTimeout: 15_000,
		trace: 'retain-on-failure'
	},
	webServer: {
		// PW_BUILT: built already, for two runs side by side (scripts/e2e-side-by-side.mjs)
		command: `${process.env.PW_BUILT ? '' : 'npm run build && '}node server/index.mjs`,
		url: `http://127.0.0.1:${PORT}/api/health`,
		timeout: 180_000,
		// what the server ran is written as it ends by itself
		...(process.env.E2E_COVERAGE && {
			gracefulShutdown: { signal: 'SIGTERM', timeout: 20_000 }
		}),
		reuseExistingServer: false,
		env: {
			NODE_ENV: 'production',
			PORT: String(PORT),
			HOST: bindHost,
			ORIGIN: baseURL,
			DATA_DIR: dataDir,
			APP_KEY: Buffer.alloc(32, 42).toString('base64'),
			SESSION_SECURE: 'false',
			LOG_LEVEL: 'warn',
			AGENT_SOCKET: resolve(dataDir, 'agent.sock'),
			// test-only seam: deterministic fake monitoring data (src/lib/server/host/metrics-fake.ts)
			ATC_E2E_FAKE_STATS: '1',
			// (weekly) the lines of the server the tests run: scripts/e2e-coverage.mjs
			...(process.env.E2E_COVERAGE && { NODE_V8_COVERAGE: resolve('coverage/raw') })
		}
	},
	projects: [
		{
			name: 'desktop',
			...filesOf('desktop'),
			use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }
		},
		{
			// Pixel 7 is a Chromium device (390 px wide class). With PW_WEBKIT=1 (`webkit.yml`) the
			// same project is Playwright's WebKit as an iPhone, the engine every browser on an iPhone
			// has: every automatic test ran in Chromium only. It keeps the name:
			// the tests and the stand-ins know the phone by it. The real Safari on a Mac (PW_WS,
			// below) stays a check of its own.
			name: 'phone',
			...filesOf('phone'),
			use: { ...devices[webkit ? 'iPhone 14' : 'Pixel 7'], viewport: { width: 390, height: 844 } },
			// The phone run checks what differs on a phone: the layout files whole, alerts and the VPN (what
			// somebody does from a phone; both start from an empty state of their own), and every other test
			// tagged `@phone` (sideways overflow, the menu sheet, phone-only branches). Flows that look the
			// same at any width run on the desktop only. A new test that asserts phone layout gets the tag.
			grep: webkit ? WEBKIT_TESTS : PHONE_TESTS
		},
		// Real WebKit projects: only meaningful against a remote macOS browser server (PW_WS).
		...(remoteWs
			? [
					{
						name: 'safari',
						use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } }
					},
					{ name: 'iphone', use: { ...devices['iPhone 14'] } }
				]
			: [])
	]
});
