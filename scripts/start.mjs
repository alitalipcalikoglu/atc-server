import { execFileSync } from 'node:child_process';
import { bringUp } from './lib/units.mjs';

for (const u of ['atc-agent', 'atc-panel']) bringUp('start', [u]);
execFileSync('systemctl', ['--no-pager', 'status', 'atc-agent', 'atc-panel'], { stdio: 'inherit' });
