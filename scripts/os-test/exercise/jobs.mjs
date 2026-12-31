// Scripts, variables, archives and files: what runs for an account.
import { must, sh } from '../kit.mjs';
import { logs, call } from './shared.mjs';

export const jobs = {
	// systemd-run of Ubuntu 26.04 replaced every ${…} in a script with nothing
	'scripts of jobs': async () => {
		logs.length = 0;
		await call('job.runSteps', {
			lockKey: 'os-test',
			user: 'root',
			cwd: '/',
			env: { ATC_X: 'abcde' },
			path: [],
			steps: [
				{
					name: 'x',
					cmd: 'bash',
					args: ['-c', 'y=${ATC_X#ab}; echo "got:${y%e}:${none-default}"'],
					timeoutMs: 20_000,
					okCodes: [0]
				}
			],
			stopOnError: true
		});
		must(logs.includes('got:cd:default'), `the script was changed: ${logs.join(' | ')}`);
	},
	// before: every line a step wrote was a frame to the panel, however fast they came and
	// whether or not the panel read them: the root agent's memory held what waited
	'a step that writes faster than it is read': async () => {
		logs.length = 0;
		const rss = () => Number(sh('ps -o rss= -p "$(systemctl show -p MainPID --value atc-agent)"'));
		const before = rss();
		const r = await call('job.runSteps', {
			lockKey: 'os-test-flood',
			user: 'root',
			cwd: '/',
			env: {},
			path: [],
			steps: [
				{
					name: 'flood',
					cmd: 'bash',
					args: ['-c', 'yes "a line that says nothing new" | head -n 4000000; echo the-end'],
					timeoutMs: 120_000,
					okCodes: [0]
				}
			],
			stopOnError: true,
			output: 'log'
		});
		must(r.ok, 'the step did not end well');
		must(logs.at(-1) === 'the-end', `the last line is missing: ${logs.at(-1)}`);
		must(
			logs.some((l) => / lines left out: /.test(l)),
			'nothing says how many lines were left out'
		);
		must(logs.length < 200_000, `${logs.length} of 4000000 lines were sent`);
		// kilobytes: the agent holds a bounded part of what was written (130 MB)
		must(rss() - before < 60_000, `the agent grew by ${rss() - before} kB`);
		await call('agent.ping');
	},
	// before: the programs of root in front of a step had the application's variables;
	// the loader obeyed LD_PRELOAD in each of them. It complains once in every program that has it.
	'variables of an account in a job': async () => {
		sh('id atcenv >/dev/null 2>&1 || useradd --create-home --shell /bin/bash atcenv');
		const job = (steps) =>
			call('job.runSteps', {
				lockKey: 'os-test-env',
				user: 'atcenv',
				cwd: '/home/atcenv',
				env: { LD_PRELOAD: '/nonexistent/atc-os-test.so', ATC_Y: 'two words' },
				path: [],
				steps: steps.map((s) => ({ ...s, timeoutMs: 20_000, okCodes: [0] })),
				stopOnError: true
			});
		logs.length = 0;
		await job([{ name: 'true', cmd: '/bin/true', args: [] }]);
		const complaints = logs.filter((l) => l.includes('LD_PRELOAD')).length;
		must(
			complaints === 1,
			`the loader was asked in ${complaints} programs, not in one: ${logs.join(' | ')}`
		);
		logs.length = 0;
		await job([
			{
				name: 'show',
				cmd: 'bash',
				args: ['-c', 'unset LD_PRELOAD; echo "got:$(id -un):$ATC_Y:$HOME:$(id -G | wc -w)"']
			}
		]);
		must(
			logs.includes('got:atcenv:two words:/home/atcenv:1'),
			`the step did not get its account and variables: ${logs.join(' | ')}`
		);
		must(sh('ls /run/atc-server/env | wc -l') === '0', 'the file of the variables was left behind');
		must(sh('stat -c %a /run/atc-server/env') === '711', 'the folder of the variables is open');
	},
	// before: root opened an archive straight into its destination, through a link that
	// waited there under a name of the archive
	'archives into a folder with a link': async () => {
		const at = '/srv/atc-os-archive';
		sh(`rm -rf ${at} && mkdir -p ${at}/src/data ${at}/outside`);
		sh(`echo hi > ${at}/src/data/x.txt && echo top > ${at}/src/readme.txt`);
		sh(`cd ${at}/src && tar -czf ../a.tar.gz --no-recursion data/x.txt readme.txt`);
		sh(
			`command -v zip >/dev/null || apt-get install -y -qq zip; cd ${at}/src && zip -q ../a.zip data/x.txt readme.txt`
		);
		for (const name of ['a.tar.gz', 'a.zip']) {
			const open = () =>
				call('fs.extract', { archive: `${at}/${name}`, dest: `${at}/dest`, stripTop: false });
			sh(`rm -rf ${at}/dest && mkdir ${at}/dest && ln -s ${at}/outside ${at}/dest/data`);
			const refused = await open().then(
				() => 'opened',
				(e) => e.message
			);
			must(/conflict/.test(refused), `${name} was not refused: ${refused}`);
			must(sh(`ls -A ${at}/outside`) === '', `${name} was written through the link`);
			must(sh(`ls -A ${at}/dest`) === 'data', `${name} left its work behind`);
			sh(`rm ${at}/dest/data`);
			await open();
			must(sh(`cat ${at}/dest/data/x.txt`) === 'hi', `${name} was not opened`);
			must(
				sh(`ls -A ${at}/dest | sort | tr '\\n' ' '`) === 'data readme.txt',
				`${name}: more than the archive`
			);
			must(sh('ls -A /var/cache/atc-server/extracts') === '', `${name} left a note behind`);
		}
		sh(`rm -rf ${at}`);
	},
	// before: root changed files by their names; a link an application had put under a
	// name took the mode, or the content, to a file of the system. Through the real worker here.
	'files of an account through links': async () => {
		const at = '/srv/atc-os-held';
		sh(`rm -rf ${at} && mkdir -p ${at}/app/data/deep ${at}/system`);
		sh(
			`echo secret > ${at}/system/shadow && chmod 600 ${at}/system/shadow && chmod 700 ${at}/system`
		);
		sh(`echo a > ${at}/app/data/a.txt && echo b > ${at}/app/data/deep/b.txt`);
		sh(`ln -s ${at}/system/shadow ${at}/app/data/link && ln -s ${at}/system ${at}/app/data/dir`);
		await call('fs.chmod', { path: `${at}/app`, mode: 0o750, recursive: true });
		must(
			sh(`stat -c %a ${at}/app/data/a.txt ${at}/app/data/deep/b.txt ${at}/app/data/deep`) ===
				'750\n750\n750',
			'the tree did not get its mode'
		);
		must(
			sh(`stat -c %a ${at}/system ${at}/system/shadow`) === '700\n600',
			'a link took the mode out of the tree'
		);
		const top = await call('fs.chmod', {
			path: `${at}/app/data/dir`,
			mode: 0o777,
			recursive: true
		}).then(
			() => 'changed',
			(e) => e.message
		);
		must(sh(`stat -c %a ${at}/system`) === '700', `the mode went through a link: ${top}`);
		const wrote = await call('fs.write', { path: `${at}/app/data/link`, content: 'mine' }).then(
			() => 'written',
			(e) => e.message
		);
		must(sh(`cat ${at}/system/shadow`) === 'secret', `written through a link: ${wrote}`);
		await call('fs.write', { path: `${at}/app/data/new.txt`, content: 'new' });
		must(sh(`cat ${at}/app/data/new.txt`) === 'new', 'an ordinary file was not written');
		// a copy takes a link as the link it is, never what it points at
		await call('fs.transfer', { from: `${at}/app/data`, to: `${at}/app/copy`, move: false });
		must(
			sh(`readlink ${at}/app/copy/link`) === `${at}/system/shadow`,
			'the link was not copied as a link'
		);
		must(sh(`cat ${at}/app/copy/deep/b.txt`) === 'b', 'the copy lost a file');
		must(sh(`ls -A ${at}/system`) === 'shadow', 'the copy wrote into the folder of the link');
		sh(`rm -rf ${at}`);
	}
};
