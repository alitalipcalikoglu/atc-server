#!/usr/bin/env node
// Some of GitHub's machines come with a program of GitHub's own on port 443 (`outbound-proxy`). The
// installer refuses such a machine, rightly: on a server that program would be the user's. So the
// failed jobs are run again, on other machines, when that is the only reason any of them failed; a
// run with one real failure is left alone. Run by .github/workflows/rerun-busy-port.yml, which
// waits here for the outcome: a run started with the token of a workflow starts no other workflow.
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const TRIES = 3;
/** The refusal of install.sh (`web_free`) with the program of GitHub's machines in it. */
export const BUSY_PORT = /443 portunu başka bir program kullanıyor \([^)\n]*outbound-proxy/;

/**
 * @param {{ name: string, conclusion: string | null, log: string | null }[]} jobs
 * @returns {{ again: boolean, why: string }}
 */
export function verdict(jobs) {
	const failed = jobs.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out');
	if (failed.length === 0) return { again: false, why: 'no job failed' };
	const real = failed.filter((j) => !j.log || !BUSY_PORT.test(j.log)).map((j) => j.name);
	return real.length > 0
		? { again: false, why: `failed for another reason: ${real.join(', ')}` }
		: { again: true, why: `port 443 was taken: ${failed.map((j) => j.name).join(', ')}` };
}

/**
 * @param {{ jobs: () => Promise<{ name: string, conclusion: string | null, log: string | null }[]>,
 *   rerun: () => Promise<void>, ended: (attempt: number) => Promise<void>,
 *   say: (line: string) => void }} run
 */
export async function rerunBusy({ jobs, rerun, ended, say }) {
	for (let attempt = 1; ; attempt++) {
		const { again, why } = verdict(await jobs());
		say(`attempt ${attempt}: ${why}`);
		if (!again) return;
		if (attempt > TRIES) return say(`given up after ${TRIES} more attempts`);
		// started again by hand in the meantime: that one is waited for
		await rerun().catch((e) => {
			if (!/already running/.test(String(e))) throw e;
			say('the run was started again already');
		});
		await ended(attempt + 1);
	}
}

async function main() {
	const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, RUN_ID } = process.env;
	const base = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions`;
	const api = async (path, method = 'GET') => {
		const r = await fetch(`${base}${path}`, {
			method,
			headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
			signal: AbortSignal.timeout(60_000)
		});
		if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${await r.text()}`);
		return r;
	};
	await rerunBusy({
		say: (line) => console.log(line),
		jobs: async () => {
			const { jobs } = await (await api(`/runs/${RUN_ID}/jobs?filter=latest&per_page=100`)).json();
			const out = [];
			for (const { id, name, conclusion } of jobs) {
				const failed = conclusion === 'failure' || conclusion === 'timed_out';
				// a log that cannot be read is no reason to run anything again
				const log = failed
					? await api(`/jobs/${id}/logs`).then(
							(r) => r.text(),
							() => null
						)
					: null;
				out.push({ name, conclusion, log });
			}
			return out;
		},
		rerun: async () => void (await api(`/runs/${RUN_ID}/rerun-failed-jobs`, 'POST')),
		ended: async (attempt) => {
			for (;;) {
				await sleep(30_000);
				const run = await (await api(`/runs/${RUN_ID}`)).json();
				if (run.run_attempt >= attempt && run.status === 'completed') return;
			}
		}
	});
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
