// The operating system this agent runs on.
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { osRelease, type OsRelease } from './release.ts';
import { debian } from './debian.ts';
import { ubuntu } from './ubuntu.ts';
import type { AutoUpdates, Platform } from './types.ts';

/** Every supported system; a new one is added here and nowhere else in the agent. */
export const PLATFORMS: readonly Platform[] = [ubuntu, debian];

/**
 * By `ID` alone. A relative (`ID_LIKE`) is not taken for the system it resembles: its repositories
 * and versions differ. The version is the installer's business, so an upgraded system keeps working.
 */
export const findPlatform = (release: OsRelease): Platform | undefined =>
	PLATFORMS.find((p) => p.id === release.ID);

let current: Platform | undefined;
export function platform(): Platform {
	const release = osRelease();
	current ??= findPlatform(release);
	if (!current)
		throw new AgentError('conflict', `unsupported operating system: ${release.ID ?? 'unknown'}`);
	return current;
}

/** For the ops that change the automatic patches; the settings page shows its absence. */
export function autoUpdates(): AutoUpdates {
	const driver = platform().autoUpdates;
	if (!driver) throw new AgentError('not_found', 'this system has no automatic updates to manage');
	return driver;
}
