// The names of an app's pm2 processes.
export const pm2Name = (id: string) => `app-${id}`;
/** Whether a pm2 process belongs to the app: its own name or `<name>:<entry>` of an ecosystem entry. */
export const ownsProcess = (id: string, processName: string): boolean =>
	processName === pm2Name(id) || processName.startsWith(`${pm2Name(id)}:`);
/** The app a pm2 process belongs to, from its name (`app-<id>` or `app-<id>:<entry>`); null for others. */
export const appOfProcess = (processName: string): string | null => {
	if (!processName.startsWith('app-')) return null;
	const id = processName.slice(4).split(':')[0];
	return id && ownsProcess(id, processName) ? id : null;
};
