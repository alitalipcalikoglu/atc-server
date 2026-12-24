// What `npm run update` runs. Without `--from` it could only update an installation that kept a
// source checkout: on every other one it printed its usage, and the newest release was installed
// by fetching the installer by hand (audit 2026-12-23).

/**
 * The installer to run and its arguments, or null when there is none to run.
 * - `--from <dir>`: that source tree or unpacked release;
 * - a source checkout kept beside the installation: that;
 * - otherwise the installer of the release in use, which fetches the newest release and checks
 *   its signature before anything of it is run.
 */
export function updatePlan({ from, appDir, exists }) {
	if (from) return { installer: `${from}/install.sh`, args: ['--from', from, '--yes'] };
	if (exists(`${appDir}/src/install.sh`))
		return { installer: `${appDir}/src/install.sh`, args: ['--from', `${appDir}/src`, '--yes'] };
	if (exists(`${appDir}/current/install.sh`))
		return { installer: `${appDir}/current/install.sh`, args: ['--release', 'latest', '--yes'] };
	return null;
}
