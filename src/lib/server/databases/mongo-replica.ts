// MongoDB as a replica set of one member: transactions and change streams (Prisma, Meteor, Debezium)
// need one, and one server is enough for them. Run as the command of the container.

/** There once the member takes writes; in memory, so every start has to earn it again. */
export const MONGO_READY = '/data/configdb/ready';

/**
 * Whether it takes writes, and the set made when there is none yet. Asked without signing in: the
 * password in the environment is the one of the day the container was made. Making the set needs an
 * account, and happens at the first start only, or after a change of this setting, which makes the
 * container again.
 */
const TURN = [
	"const at = (who) => new Mongo('mongodb://' + who + '127.0.0.1/?directConnection=true&authSource=admin').getDB('admin')",
	"const said = at('').hello()",
	'if (said.setName) quit(said.isWritablePrimary ? 0 : 1)',
	"const env = process.env, as = encodeURIComponent(env.MONGO_INITDB_ROOT_USERNAME) + ':' + encodeURIComponent(env.MONGO_INITDB_ROOT_PASSWORD) + '@'",
	"at(as).runCommand({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:27017' }] } })",
	'quit(1)'
].join('; ');

/**
 * The key is between the members, and there is only one: a new one at each start is as good as one
 * that is kept. The history of writes gets the smallest size there is; by default it takes a
 * twentieth of the disk.
 */
export const MONGO_REPLICA = [
	'umask 077; head -c 512 /dev/urandom | base64 -w0 >/data/configdb/key || exit 1',
	`(umask 022; export HOME=/tmp; until mongosh --nodb --quiet --norc --eval "${TURN}" >/dev/null 2>&1; do sleep 2; done; touch ${MONGO_READY}) &`,
	'umask 022; exec docker-entrypoint.sh mongod --replSet rs0 --keyFile /data/configdb/key --oplogSize 990'
].join('\n');
