// Takes a site away: out of Caddy first, then its records, its repository, its files.
import { agent } from '#lib/server/agent/client.js';
import { dropHook } from '#lib/server/apps/deploy-hooks.js';
import { deleteJobKind } from '#lib/server/apps/deploy-jobs.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import { caddyOrUndo } from '#lib/server/caddy/load-or-undo.js';
import { mirrorDir, removeMirror, siteMirrorId } from '#lib/server/git/git-access.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { type Job, startJob } from '#lib/server/platform/jobs.js';
import { buildHome, removeBuilder } from '#lib/server/sites/site-build.js';
import { siteDir, siteSource } from '#lib/server/sites/site-deploy.js';
import { dropRecords } from '#lib/server/sites/site-dns.js';
import { clearLeftover, noteLeftover } from '#lib/server/sites/site-leftovers.js';
import { parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { deleteSite } from '#lib/server/sites/sites.js';
import { clearVisits } from '#lib/server/sites/visits.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';

export type DnsDrop = Awaited<ReturnType<typeof dropRecords>>;

/** `records`: told what became of the DNS records, when they were asked to go as well. */
export const removeSite = (
	previous: SiteRow,
	dropDns: boolean,
	records: (dropped: DnsDrop) => void
): Job =>
	startJob(
		deleteJobKind('site', previous.id),
		async (emit, signal) => {
			emit(`removing ${previous.id} from Caddy`);
			// written down before the record goes: a stop or a restart from here on leaves
			// files that the next start of the panel removes
			noteLeftover(previous.id);
			const putBack = deleteSite(previous.id);
			await caddyOrUndo(() => {
				// put back unless a site of that name was made meanwhile
				putBack();
				clearLeftover(previous.id);
			});
			// the site is gone for good now: its deploy records and their logs go with it, or a
			// site made under the same name later would show them as its own history
			dropDeploys('site', previous.id);
			await dropHook('site', previous.id, siteSource(previous));
			// asked for in the confirm: the records pointing here go; a failure is only reported
			if (dropDns) records(await dropRecords(parseDomains(previous), emit));
			// The files go last: a refused config keeps the site and its releases. A proxy or app site
			// may have been static before, so this does not depend on the kind; most have no directory.
			// The record is gone by now, so what cannot be deleted is said by name: the job ends
			// as failed, and the folder can be deleted from the Files page.
			const left = async (path: string, work: Promise<void>) =>
				work.catch((err: unknown) => {
					if (signal.aborted) throw err;
					throw new Error(
						`the site is removed, but ${path} could not be deleted and is still on the disk: ${errMessage(err)}`
					);
				});
			await left(`/var/log/caddy/site-${previous.id}.log`, clearVisits(previous.id, true));
			await left(
				mirrorDir(siteMirrorId(previous.id)),
				removeMirror(siteMirrorId(previous.id), agent)
			);
			await left(buildHome(previous.id), removeBuilder(previous.id, agent));
			emit(`deleting ${siteDir(previous.id)}`);
			await left(
				siteDir(previous.id),
				removeGone(agent, siteDir(previous.id), {
					recursive: true,
					timeoutMs: UNLIMITED_MS,
					signal
				})
			);
			clearLeftover(previous.id);
		},
		{ exclusive: true, cancellable: true }
	);
