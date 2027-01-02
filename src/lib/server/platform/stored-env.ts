// The variables of an app as its record holds them: encrypted, as JSON.
import { z } from 'zod';
import { decryptSecret } from '#lib/server/crypto.js';

const schema = z.record(z.string(), z.string());

export const storedEnv = (envEnc: string): Record<string, string> =>
	schema.parse(JSON.parse(decryptSecret(envEnc)));
