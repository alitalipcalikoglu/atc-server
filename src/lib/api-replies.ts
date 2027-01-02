// What the panel's own endpoints answer to its pages, in one place for both ends: the endpoint is
// held to its line with `satisfies`, the page reads it with `getJson`. A field renamed at one end
// alone was an empty list on the screen, and nothing said so.
import type { PausePage } from '#lib/backups.js';
import type { DataField } from '#lib/db-data.js';
import type { OfferedDatabase } from '#lib/databases.js';
import type { DiskUse } from '#lib/disk-use.js';
import type { ImageInfo } from '#lib/docker-image.js';
import type { HubTag, PruneImpact, PruneVolumes, VolumeOption } from '#lib/docker.js';
import type { RunProblem } from '#lib/backups.js';
import type { ServerPart, ServerView } from '#lib/servers.js';
import type { Place } from '#lib/files.js';
import type { BranchOption, DeviceState, RepoOption } from '#lib/git-accounts.js';
import type { JobSummary } from '#lib/jobs.js';
import type { MailDnsRemoval, MailDnsView } from '#lib/mail.js';
import type { SearchItem } from '#lib/search-pages.js';
import type { BansPage } from '#lib/security.js';
import type { RuntimeEnv } from '#lib/server/apps/app-runtime.js';
import type { StoreFacts } from '#lib/store.js';
import type { SiteDns } from '#lib/server/dns/records.js';
import type { ImageHit } from '#lib/server/docker/docker.js';
import type { EditFile } from '#lib/server/host/file-edit.js';
import type { FileListData } from '#lib/server/host/files-view.js';
import type { MetricPoint, RangeValue } from '#lib/shared/stats.js';
import type { TaskRunView } from '#lib/tasks.js';
import type { TerminalList } from '#lib/terminal-list.js';

/** A folder or a file, as the pickers list it. */
export type PickerEntry = { name: string; path: string; type: 'dir' | 'file' };

export type Replies = {
	'apps/runtime-env': { processes: RuntimeEnv[] };
	'backups/pausable': PausePage;
	'backups/schedule': { valid: boolean; runs: string[] };
	'databases/offered': { databases: OfferedDatabase[] } | { error: string };
	'databases/row': { fields: DataField[] };
	'databases/versions': { versions: string[]; default: string };
	'disk-use': DiskUse;
	'docker/image-config': ImageInfo;
	'docker/networks': { networks: string[] };
	'docker/prune': PruneImpact;
	'docker/prune/volumes': PruneVolumes;
	'docker/search': { images: ImageHit[] };
	'docker/stack-compose': { compose: string };
	'docker/stack-data': { names: string[] };
	'docker/tags': { tags: HubTag[] };
	'docker/volumes': { volumes: VolumeOption[] };
	'files/list': { path: string; entries: PickerEntry[] };
	'files/places': { places: Place[] };
	'files/read': EditFile;
	'files/view': FileListData;
	'git/branches': { branches: BranchOption[] };
	'git/device': DeviceState;
	'git/repos': { repos: RepoOption[] };
	jobs: { jobs: JobSummary[] };
	log: { log: string };
	push: { publicKey: string; endpoints: string[] };
	'mail/dns/removal': { view: MailDnsRemoval } | { error: string };
	'mail/dns': { view: MailDnsView } | { error: string };
	servers: { servers: ServerView[] };
	'servers/parts': { parts: ServerPart[] } | { error: string };
	'backups/problems': { problems: RunProblem[] };
	search: { items: SearchItem[] };
	'security/bans': BansPage;
	'sites/dns': SiteDns;
	'stats/history': { range: RangeValue; points: MetricPoint[] };
	'store/state': StoreFacts;
	'tasks/runs': { runs: TaskRunView[] };
	'terminal/sessions': TerminalList;
};
