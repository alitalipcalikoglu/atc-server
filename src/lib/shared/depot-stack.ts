/** The Compose stack of the backup service; it is managed from the Backups page only. */
export const DEPOT_STACK = 'atc-depot';
/** Where the backups of one server lie, under the folder the owner chose. */
export const depotFolder = (folder: string, user: string): string =>
	`${folder.replace(/\/+$/, '')}/${DEPOT_STACK}/${user}`;
/** The only folders the agent makes a volume of. */
export const DEPOT_FOLDER = /^(?:\/[^/]+)*\/atc-depot\/[a-z][a-z0-9-]{0,30}$/;
