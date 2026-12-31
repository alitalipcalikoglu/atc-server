// Where the code of an application or a site comes from: a Git repository, a folder, an upload.
import { sharedPath } from '#lib/server/apps/release-path.js';
import { z } from 'zod';

export const gitUrl = z
	.string()
	.trim()
	.max(500)
	.regex(
		/^(git@[\w.-]+:[\w./-]+(\.git)?|ssh:\/\/[\w.@-]+(:\d+)?\/[\w./-]+|https:\/\/[\w.-]+(:\d{1,5})?\/[\w./-]+(\.git)?)$/,
		'git url'
	);

export const branchName = z
	.string()
	.trim()
	.min(1)
	.max(100)
	.regex(/^[\w./-]+$/, 'branch')
	.refine((b) => !b.startsWith('-') && !b.includes('..'), 'branch');

export const sourceSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('git'),
		url: gitUrl,
		branch: branchName,
		publicKey: z.string().optional(),
		/** Set when the repository was picked from an account (git-accounts.ts). */
		accountId: z.string().max(64).optional(),
		/** `owner/name` on the account's server. */
		repo: z.string().max(500).optional(),
		/** Private submodules on the same server are read with the account as well. */
		submodules: z.boolean().optional(),
		/** A site's: the folder of the repository that is published. */
		folder: sharedPath.optional(),
		/** Id of the deploy key registered in the repository through the account. */
		deployKeyId: z.number().int().optional()
	}),
	z.object({ kind: z.literal('archive') })
]);

export type AppSource = z.infer<typeof sourceSchema>;
