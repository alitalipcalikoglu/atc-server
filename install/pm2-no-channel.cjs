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
const path = require('node:path');

const spawn = childProcess.spawn;

// pm2 reads the package.json of an app at each start for its version, as root and in the one thread
// that serves all apps. A pipe an app put in its place was waited for without end, and pm2 with it.
const LARGEST = 1024 * 1024;
function readPlain(file) {
	let fd;
	try {
		// (does not wait for the other end of a pipe)
		fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY);
		const st = fs.fstatSync(fd);
		return st.isFile() && st.size <= LARGEST ? fs.readFileSync(fd, 'utf8') : null;
	} catch {
		return null;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}
/** As pm2 looks for it: the nearest package.json that reads, from the program upwards. */
function versionOf(from) {
	for (let at = path.resolve(String(from)); ; at = path.dirname(at)) {
		const text = readPlain(path.join(at, 'package.json'));
		try {
			if (text) return JSON.parse(text.replace(/^\uFEFF/, '')).version;
		} catch {
			// the next one up
		}
		if (at === path.dirname(at)) return 'N/A';
	}
}
try {
	require('pm2/lib/Utility.js').findPackageVersion = versionOf;
} catch {
	// not beside pm2 (the tests of this file)
}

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
