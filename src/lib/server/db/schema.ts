import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const setting = sqliteTable('setting', {
	key: text('key').primaryKey(),
	/** JSON encoded value. */
	value: text('value').notNull(),
	/** ISO 8601 timestamp. */
	updatedAt: text('updated_at').notNull()
});

export const auditLog = sqliteTable(
	'audit_log',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		/** ISO 8601 timestamp. */
		at: text('at').notNull(),
		actor: text('actor').notNull(),
		action: text('action').notNull(),
		target: text('target'),
		/** JSON encoded detail. */
		detail: text('detail'),
		ip: text('ip')
	},
	(t) => [index('audit_log_at_idx').on(t.at)]
);
