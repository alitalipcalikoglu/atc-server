// The PHP versions of the server, as the panel sees them: listed, installed and removed as jobs.
import { agent } from '#lib/server/agent/client.js';
import { listApps } from '#lib/server/apps/apps.js';
import { phpOf } from '#lib/server/apps/php-settings.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { PHP_VERSIONS, phpSupported, type PhpVersion } from '#lib/shared/php.js';

export const listPhp = async (): Promise<{ version: PhpVersion; release: string }[]> =>
	(await agent.call('php.list', {}, { timeoutMs: 30_000 })).versions;

/** The version an app's row names; a damaged row counts as none, so that a list still opens. */
export function phpVersionOf(row: { php: string | null }): PhpVersion | null {
	try {
		return phpOf(row)?.version ?? null;
	} catch {
		return null;
	}
}

export type PhpVersionView = {
	version: PhpVersion;
	/** The exact release; null where the version is not installed. */
	release: string | null;
	/** Day its security fixes end, and whether that day is still to come. */
	until: string;
	supported: boolean;
	usedBy: number;
};
/** Every version the panel offers, the installed ones with what uses them. */
export async function phpVersions(): Promise<PhpVersionView[]> {
	const here = new Map((await listPhp()).map((v) => [v.version, v.release]));
	const used = listApps().map(phpVersionOf);
	return PHP_VERSIONS.map(({ version, until }) => ({
		version,
		release: here.get(version) ?? null,
		until,
		supported: phpSupported(version),
		usedBy: used.filter((v) => v === version).length
	}));
}

/** One package job at a time: both wait for apt anyway. */
const phpJob = (op: 'php.install' | 'php.remove', version: PhpVersion): Job =>
	startJob(
		op,
		async (emit) => {
			emit(`-- PHP ${version}`);
			await agent.call(
				op,
				{ version },
				{
					timeoutMs: 45 * 60_000,
					onEvent: (event, data) => {
						if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
					}
				}
			);
		},
		{ exclusive: true }
	);
export const installPhp = (version: PhpVersion): Job => phpJob('php.install', version);
export const removePhp = (version: PhpVersion): Job => phpJob('php.remove', version);
