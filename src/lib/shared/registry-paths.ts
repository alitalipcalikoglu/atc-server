// Where the agent keeps the logins of private image registries in the clear (root only). The panel
// keeps them encrypted and hands them over again after a restore, so backups leave these out.
export const REGISTRY_ACCOUNTS_FILE = '/etc/atc-server/registry-accounts.json';
/** DOCKER_CONFIG of the compose runs: the same logins in Docker's own format. */
export const REGISTRY_CONFIG_DIR = '/etc/atc-server/docker';
