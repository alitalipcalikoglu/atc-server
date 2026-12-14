import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Db } from './db/index.js';
import { setting } from './db/schema.js';

/** One zod schema per setting key. Unknown keys are rejected at compile time. */
export const settingSchemas = {
	app_name: z.string().trim().min(1).max(40)
} as const;

export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.infer<(typeof settingSchemas)[K]>;

export function getSetting<K extends SettingKey>(
	key: K,
	database: Db = getDb()
): SettingValue<K> | undefined {
	const row = database.select().from(setting).where(eq(setting.key, key)).get();
	if (!row) return undefined;
	try {
		const parsed = settingSchemas[key].safeParse(JSON.parse(row.value));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

export function setSetting<K extends SettingKey>(
	key: K,
	value: SettingValue<K>,
	database: Db = getDb()
): void {
	const parsed = settingSchemas[key].parse(value);
	const row = { key, value: JSON.stringify(parsed), updatedAt: new Date().toISOString() };
	database
		.insert(setting)
		.values(row)
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: row.value, updatedAt: row.updatedAt }
		})
		.run();
}
