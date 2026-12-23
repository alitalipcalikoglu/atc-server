// For the scripts of scripts/os-test: a look at a port of this system from outside of it. A
// connection made on the system itself never takes the path of what Docker forwards (its chain
// DOCKER-USER is not asked), so a second network namespace on a cable of its own stands in for the
// rest of the world.
import { execSync } from 'node:child_process';

const sh = (command) => execSync(command, { encoding: 'utf8', shell: '/bin/bash' }).trim();
const NS = 'os-outside';
const HERE = '10.213.77.1';
const THERE = '10.213.77.2';

function plug() {
	if (sh(`ip netns list | grep -c '^${NS}\\b' || true`) !== '0') return;
	sh(`ip link del os-out0 2>/dev/null || true`);
	sh(`ip netns add ${NS}`);
	sh(`ip link add os-out0 type veth peer name os-out1 && ip link set os-out1 netns ${NS}`);
	sh(`ip addr add ${HERE}/24 dev os-out0 && ip link set os-out0 up`);
	sh(
		`ip netns exec ${NS} sh -c 'ip link set lo up && ip addr add ${THERE}/24 dev os-out1 && ip link set os-out1 up'`
	);
}

/**
 * The HTTP status a web server on `port` of this system gives to somebody outside of it; `000` when
 * nothing comes back in four seconds.
 */
export function fromOutside(port) {
	plug();
	return sh(
		`ip netns exec ${NS} curl -s -o /dev/null -m 4 -w '%{http_code}' http://${HERE}:${port}/ || true`
	);
}

/** The same question asked on the system itself: says whether the server behind the port is up. */
export const fromHere = (port) =>
	sh(`curl -s -o /dev/null -m 4 -w '%{http_code}' http://127.0.0.1:${port}/ || true`);
