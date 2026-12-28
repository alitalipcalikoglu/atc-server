// Loaded into the daemon of pm2 before its own code (pm2-root.service).
//
// pm2 gives every app a message channel to its daemon, which runs as root and serves all apps. The
// daemon trusts what comes over it: `process.send(null)` ended it, and every app with it; a message
// of another kind renamed the app there, and the panel lost sight of it. Neither the panel nor the
// apps' runner uses the channel. So the apps get one that ends here: they may send what they like
// (`process.send('ready')` works as before), and it is thrown away unread.
//
// And each app starts in the control group of its account (agent/src/app-groups.ts). What it takes
// before the agent finds it, some seconds later, was counted for pm2 and not for the app.
'use strict';
const childProcess = require('node:child_process');
const fs = require('node:fs');

const spawn = childProcess.spawn;

const GROUP = process.env.ATC_APPS_GROUP || '/sys/fs/cgroup/system.slice/pm2-root.service';
/** The agent makes the group; until it did, and where it cannot, the app starts where pm2 is. */
function place(child, uid) {
	if (!child.pid || !(Number(uid) > 0)) return;
	try {
		fs.writeFileSync(`${GROUP}/app-${Number(uid)}/cgroup.procs`, String(child.pid), { flag: 'r+' });
	} catch {
		// the agent moves it at its next look
	}
}

childProcess.spawn = function (command, args, options) {
	const at = Array.isArray(options?.stdio) ? options.stdio.indexOf('ipc') : -1;
	if (at < 0) return spawn.call(this, command, args, options);
	const child = spawn.call(this, command, args, {
		...options,
		stdio: options.stdio.with(at, 'pipe'),
		env: {
			...(options.env ?? process.env),
			NODE_CHANNEL_FD: String(at),
			NODE_CHANNEL_SERIALIZATION_MODE: 'json'
		}
	});
	place(child, options.uid);
	const channel = child.stdio?.[at];
	// the app closes its end when it likes, and what it sends must not wait for a reader
	channel?.on('error', () => undefined);
	channel?.resume();
	channel?.unref();
	return child;
};
