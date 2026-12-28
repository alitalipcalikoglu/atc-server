// Paths inside a release, as the forms and the settings of an app name them.
import { z } from 'zod';

/** A release-relative path without `.`/`..` segments, made of [A-Za-z0-9_.-] segments only. */
export const sharedPath = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.refine((p) => {
		const segs = p.replace(/\/+$/, '').split('/');
		return segs.every((s) => /^[\w.-]+$/.test(s) && s !== '.' && s !== '..');
	}, 'path')
	.transform((p) => p.replace(/\/+$/, ''));
/** A folder inside the repository; '' is its top. */
export const folder = z.union([z.literal(''), sharedPath]);
