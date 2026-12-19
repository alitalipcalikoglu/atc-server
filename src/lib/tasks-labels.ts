// Message lookups of the scheduled tasks.
import * as m from '#lib/paraglide/messages.js';
import type { TaskNotify, TaskPreset } from '#lib/tasks.js';

export const notifyLabels: Record<TaskNotify, () => string> = {
	fail: m.tasks_notify_fail,
	always: m.tasks_notify_always,
	never: m.tasks_notify_never
};

export const presetLabels: Record<TaskPreset, () => string> = {
	every5: m.tasks_preset_every5,
	hourly: m.tasks_preset_hourly,
	daily: m.tasks_preset_daily,
	weekly: m.tasks_preset_weekly,
	monthly: m.tasks_preset_monthly,
	custom: m.tasks_preset_custom
};
