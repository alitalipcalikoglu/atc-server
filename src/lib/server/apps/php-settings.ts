// What a PHP app runs with: one JSON value of its row, null for an app on Node.
import { folder } from '#lib/server/apps/release-path.js';
import { storedJson } from '#lib/server/platform/stored-list.js';
import { PHP_VERSION_IDS } from '#lib/shared/php.js';
import { PHP_VALUES } from '#lib/apps.js';
import { z } from 'zod';

const between = (key: keyof typeof PHP_VALUES) =>
	z.number().int().min(PHP_VALUES[key].min).max(PHP_VALUES[key].max).default(PHP_VALUES[key].value);
export const phpSettings = z.object({
	version: z.enum(PHP_VERSION_IDS),
	/** The folder whose files visitors reach, inside the app's folder; '' is that folder itself. */
	dir: folder.default(''),
	/** MB one request may use. */
	memory: between('memory'),
	/** MB of the largest file a visitor may send. */
	upload: between('upload'),
	/** Longest run of a request. */
	seconds: between('seconds'),
	/** Requests worked on at the same time. */
	children: between('children')
});
export type PhpSettings = z.infer<typeof phpSettings>;

/** The settings in a row; damaged ones stop what needed them: the app would start as something else. */
export const phpOf = (row: { php?: string | null }): PhpSettings | null =>
	row.php
		? storedJson(phpSettings, row.php, (err) => {
				throw new Error('the PHP settings of the app cannot be read', { cause: err });
			})
		: null;
