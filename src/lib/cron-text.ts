// A cron expression as a sentence ("Her gün 03:00"); null when it is not one of the usual shapes,
// and then the expression itself is shown.
import { getLocale } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';

const NUMBER = /^\d{1,2}$/;
const time = (hour: string, minute: string): string =>
	`${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
/** The name of a weekday in the panel's language; cron counts Sunday as 0 and as 7. */
const weekday = (day: number): string =>
	new Intl.DateTimeFormat(getLocale(), { weekday: 'long', timeZone: 'UTC' })
		.format(Date.UTC(2024, 0, 7 + (day % 7)))
		.toLocaleLowerCase(getLocale());

export function cronText(cron: string): string | null {
	const parts = cron.trim().split(/\s+/);
	if (parts.length !== 5) return null;
	const [minute, hour, day, month, week] = parts;
	if (month !== '*') return null;
	const every = /^\*\/(\d{1,2})$/;
	if (day === '*' && week === '*') {
		if (minute === '*' && hour === '*') return m.cron_every_minute();
		const minutes = every.exec(minute);
		if (minutes && hour === '*') return m.cron_every_minutes({ count: Number(minutes[1]) });
		if (!NUMBER.test(minute)) return null;
		if (hour === '*' && minute === '0') return m.cron_on_the_hour();
		if (hour === '*') return m.cron_hourly({ minute: minute.padStart(2, '0') });
		const hours = every.exec(hour);
		if (hours)
			return m.cron_every_hours({ count: Number(hours[1]), minute: minute.padStart(2, '0') });
		if (NUMBER.test(hour)) return m.cron_daily({ time: time(hour, minute) });
		return null;
	}
	if (!NUMBER.test(minute) || !NUMBER.test(hour)) return null;
	const at = time(hour, minute);
	if (day === '*' && /^[0-7]$/.test(week))
		return m.cron_weekly({ day: weekday(Number(week)), time: at });
	if (day === '*' && week === '1-5') return m.cron_weekdays({ time: at });
	if (NUMBER.test(day) && week === '*') return m.cron_monthly({ day, time: at });
	return null;
}

/**
 * The schedule as shown on a page: the sentence, saying that a clock time is the server's own (the
 * next run beside it may be in the viewer's zone), or the expression when it has no sentence.
 */
export function scheduleText(cron: string): string {
	const text = cronText(cron);
	if (!text) return cron;
	return NUMBER.test(cron.trim().split(/\s+/)[1] ?? '')
		? m.cron_server_time({ schedule: text })
		: text;
}
