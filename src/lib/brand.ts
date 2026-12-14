export const DEFAULT_APP_NAME = 'ATC Server';

/** Pure helper so client and server code share the name rule. */
export function appName(override?: string | null): string {
	return override && override.trim() ? override.trim() : DEFAULT_APP_NAME;
}
