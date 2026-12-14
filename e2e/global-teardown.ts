import { stopFakeAgent } from './global-setup';

export default async function globalTeardown(): Promise<void> {
	await stopFakeAgent();
}
