import { getDb, type Db } from './db/index.js';
import { auditLog } from './db/schema.js';

export function audit(
	actor: string,
	action: string,
	target?: string,
	detail?: Record<string, unknown>,
	ip?: string,
	database: Db = getDb()
): void {
	database
		.insert(auditLog)
		.values({
			at: new Date().toISOString(),
			actor,
			action,
			target: target ?? null,
			detail: detail === undefined ? null : JSON.stringify(detail),
			ip: ip ?? null
		})
		.run();
}
