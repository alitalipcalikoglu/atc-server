// For the scripts of scripts/os-test: one question to the root agent over its socket, as the panel
// asks them. `onLog` gets the lines a job writes while it runs.
import { connect } from 'node:net';

export const call = (op, params = {}, onLog = () => {}) =>
	new Promise((resolve, reject) => {
		const socket = connect('/run/atc-server/agent.sock');
		let rest = '';
		socket.on('error', reject);
		socket.on('connect', () => socket.write(JSON.stringify({ id: 'x', op, params }) + '\n'));
		socket.on('data', (data) => {
			const lines = (rest + data).split('\n');
			rest = lines.pop();
			for (const line of lines) {
				const frame = JSON.parse(line);
				if (frame.event === 'log') onLog(frame.data.line);
				if (!('ok' in frame)) continue;
				socket.end();
				if (frame.ok) resolve(frame.result);
				else reject(new Error(`${op}: ${JSON.stringify(frame.error)}`));
			}
		});
	});

/** A VPN that is off, with these ports open to its devices only (`vpn.apply`). */
export const guardPorts = (ports, own = []) =>
	call('vpn.apply', {
		enabled: false,
		// never used while the VPN is off; the form of a key is asked for all the same
		privateKey: Buffer.alloc(32, 7).toString('base64'),
		address: '10.99.0.1',
		subnet: '10.99.0.0/24',
		port: 51820,
		peers: [],
		dns: { enabled: false, names: [] },
		guards: [
			...ports.map((port) => ({ port, proto: 'tcp', via: 'docker', devices: null })),
			...own.map((port) => ({ port, proto: 'tcp', via: 'host', devices: null }))
		]
	});
