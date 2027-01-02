// Folders the panel and the agent both name: one definition, so neither can drift from the other.
/** Every hosted app lives in `<APPS_DIR>/<id>`. */
export const APPS_DIR = '/srv/apps';
/** Everything the installer put on the server: the releases, Node and its versions. */
export const PROGRAM_DIR = '/opt/atc-server';
/** install/ of the running version: tools and wrappers that hosted apps use. */
export const INSTALL_DIR = `${PROGRAM_DIR}/current/install`;
/** `<id>/log` and `<id>/base` of every database that keeps its changes (databases/rewind). */
export const REWIND_DIR = '/var/lib/atc-rewind';
