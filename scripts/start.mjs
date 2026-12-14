import { execFileSync } from 'node:child_process';
for (const u of ['atc-agent', 'atc-panel'])
	execFileSync('systemctl', ['start', u], { stdio: 'inherit' });
execFileSync('systemctl', ['--no-pager', 'status', 'atc-agent', 'atc-panel'], { stdio: 'inherit' });
