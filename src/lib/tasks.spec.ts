import { describe, expect, it } from 'vitest';
import { TASK_HOME, TASK_USER, taskHome } from './tasks.js';

describe('taskHome', () => {
	// regression: `/home/<name>` was assumed, so a task of a user whose home is elsewhere (an app user,
	// a service account) started in a folder that does not exist
	it('is the home the server has for the user', () => {
		const homes = { root: '/root', deploy: '/srv/deploy', shop: '/srv/apps/shop' };
		expect(taskHome('deploy', homes)).toBe('/srv/deploy');
		expect(taskHome('shop', homes)).toBe('/srv/apps/shop');
		expect(taskHome('root', homes)).toBe('/root');
	});
	it('names the folder of the task user before it is made, and none for an unknown user', () => {
		expect(taskHome(TASK_USER, {})).toBe(TASK_HOME);
		expect(taskHome('gone', {})).toBe('');
	});
});
