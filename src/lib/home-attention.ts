// What of the server needs a look, for the box at the top of the panel's home.
import { issueTitles } from '#lib/backup-labels.js';
import type { BackupIssue } from '#lib/backups.js';
import * as m from '#lib/paraglide/messages.js';
import { formatVersion } from '#lib/updates.js';

export type Attention = {
	testid: string;
	text: string;
	/** Where it is dealt with; without one it is the update, which opens here. */
	link?: { to: string; label: string };
	issue?: BackupIssue;
};

type Seen = {
	/** Null when the agent could not be asked. */
	securityFindings: number | null;
	unreadableSettings: readonly string[];
	backupIssues: readonly BackupIssue[];
	openAlerts: number;
	brokenChannels: readonly string[];
	panelUpdate: { version: string } | null;
};

/** What needs a look, the most serious first; the first one is the title of the box. */
export function homeAttention(data: Seen): Attention[] {
	const list: Attention[] = [];
	if (data.securityFindings)
		list.push({
			testid: 'home-findings',
			text: m.home_security_warnings({ count: data.securityFindings }),
			link: { to: '/security', label: m.home_security_link() }
		});
	if (data.unreadableSettings.length)
		list.push({
			testid: 'home-settings-unreadable',
			text: m.home_settings_unreadable({
				count: data.unreadableSettings.length,
				keys: data.unreadableSettings.join(', ')
			}),
			link: { to: '/settings', label: m.home_settings_link() }
		});
	for (const issue of data.backupIssues)
		list.push({
			testid: 'home-backup',
			issue,
			text: issueTitles[issue](),
			link: { to: '/backups', label: m.home_backup_link() }
		});
	if (data.openAlerts > 0)
		list.push({
			testid: 'home-alerts',
			text: m.home_alerts_open({ count: data.openAlerts }),
			link: { to: '/notifications?tab=events', label: m.home_alerts_link() }
		});
	if (data.brokenChannels.length > 0)
		list.push({
			testid: 'home-channels',
			text: m.home_channels_broken({ names: data.brokenChannels.join(', ') }),
			link: { to: '/notifications', label: m.home_channels_link() }
		});
	if (data.panelUpdate)
		list.push({
			testid: 'home-update',
			text: m.home_update_available({ version: formatVersion(data.panelUpdate.version) })
		});
	return list;
}
