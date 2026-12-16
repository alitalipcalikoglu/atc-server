// package.json scripts of an app's current release: listed on the Deploy tab and run on request as a
// job (`npm run <name>` as the app user, in the release directory, with the app's environment).
import { dirname } from 'node:path';
import { agent } from '#lib/server/agent/client.js';
import { appEnv, type AppRow } from '#lib/server/apps.js';
import { makeStepRunner, nodeBinFor } from '#lib/server/deploy.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import { parsePackageScripts } from '#lib/server/start-plan.js';

export type PackageScript = { name: string; command: string };

const SCRIPT_TIMEOUT_MS = 30 * 60_000;
const PACKAGE_MAX_BYTES = 256 * 1024;

export const scriptJobKind = (appId: string): string => `app.script:${appId}`;

/** The scripts of the release's package.json; [] when the file is missing or unreadable. */
export async function listPackageScripts(releaseDir: string): Promise<PackageScript[]> {
	const r = await agent
		.call('fs.read', { path: `${releaseDir}/package.json`, maxBytes: PACKAGE_MAX_BYTES })
		.catch(() => null);
	if (!r) return [];
	try {
		return parsePackageScripts(r.content);
	} catch {
		return [];
	}
}

/** Runs `npm run <script>` in the current release as a job; one script per app at a time. */
export function startScript(row: AppRow, releaseDir: string, script: string): Job {
	const nodeBin = nodeBinFor(row);
	return startJob(
		scriptJobKind(row.id),
		async (emit) => {
			const run = makeStepRunner({
				agent,
				user: row.user,
				dir: row.dir,
				env: { NODE_ENV: row.nodeEnv, PORT: String(row.port), ...appEnv(row) },
				path: [dirname(nodeBin)],
				emit
			});
			emit(`-- npm run ${script} (${releaseDir}, as ${row.user})`);
			await run('script', [
				{
					name: script,
					cmd: 'npm',
					args: ['run', script],
					cwd: releaseDir,
					timeoutMs: SCRIPT_TIMEOUT_MS,
					okCodes: [0]
				}
			]);
		},
		{ exclusive: true }
	);
}
