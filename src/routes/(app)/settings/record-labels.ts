// The names of the panel's own records, for the cards of Settings › Maintenance.
import * as m from '#lib/paraglide/messages.js';
import type { RecordKind } from '#lib/maintenance.js';

export const recordLabels: Record<RecordKind, () => string> = {
	events: m.maintenance_kind_events,
	outbox: m.maintenance_kind_outbox,
	audit: m.maintenance_kind_audit,
	loginAttempts: m.maintenance_kind_login_attempts,
	backupRuns: m.maintenance_kind_backup_runs,
	deploys: m.maintenance_kind_deploys,
	metrics: m.maintenance_kind_metrics,
	uptime: m.maintenance_kind_uptime
};
