// What the agent can be asked for the mail server. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { DOMAIN } from '../../domain.ts';
import { absPath } from './schemas.ts';

export const mailOps = {
	/**
	 * Puts the certificate of the mail server's name into the `certs` folder of its stack: the one
	 * Caddy keeps for the name, or until there is one a certificate signed by itself (mail travels
	 * encrypted with it, mail programs warn). The key never leaves the server's root.
	 */
	'mail.cert.sync': {
		params: z.object({ dir: absPath, domain: z.string().max(253).regex(DOMAIN) }).strict(),
		result: z.object({
			source: z.enum(['authority', 'self']),
			notAfter: z.string(),
			/** The files were written: they differ from the ones that were there. */
			changed: z.boolean()
		})
	}
};
