// Files of the panel's configuration that no backup takes, whatever makes it (the restic backup,
// the backup of one stack, `npm run backup`): secrets kept here in the clear that the panel holds
// encrypted in its database and writes again after a restore.

/** Where the agent keeps the logins of private image registries in the clear (root only). */
export const REGISTRY_ACCOUNTS_FILE = '/etc/atc-server/registry-accounts.json';
/** DOCKER_CONFIG of the compose runs: the same logins in Docker's own format. */
export const REGISTRY_CONFIG_DIR = '/etc/atc-server/docker';

/** Every path a backup leaves out (a folder with all in it). */
export const SENSITIVE_PATHS: readonly string[] = [REGISTRY_ACCOUNTS_FILE, REGISTRY_CONFIG_DIR];
