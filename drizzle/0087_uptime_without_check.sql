-- 0024 deleted uptime checks while foreign keys were off, and what was measured for them stayed
DELETE FROM `uptime_sample` WHERE `check_id` NOT IN (SELECT `id` FROM `uptime_check`);--> statement-breakpoint
DELETE FROM `uptime_hour` WHERE `check_id` NOT IN (SELECT `id` FROM `uptime_check`);--> statement-breakpoint
DELETE FROM `uptime_gap` WHERE `check_id` NOT IN (SELECT `id` FROM `uptime_check`);
