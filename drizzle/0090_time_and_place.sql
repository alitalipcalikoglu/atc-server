ALTER TABLE `store_install` ADD `shape` text;--> statement-breakpoint
ALTER TABLE `uptime_check` ADD `history_from` text;--> statement-breakpoint
ALTER TABLE `uptime_gap` ADD `down` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `uptime_hour` ADD `secs` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `uptime_hour` ADD `ok_secs` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `uptime_sample` ADD `secs` integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE `uptime_sample` DROP COLUMN `skipped`;--> statement-breakpoint
UPDATE `uptime_sample` SET `secs` = coalesce((SELECT `interval_min` FROM `uptime_check` WHERE `id` = `uptime_sample`.`check_id`), 1) * 60;--> statement-breakpoint
UPDATE `uptime_hour` SET
	`secs` = `n` * 60 * coalesce((SELECT `interval_min` FROM `uptime_check` WHERE `id` = `uptime_hour`.`check_id`), 1),
	`ok_secs` = `ok` * 60 * coalesce((SELECT `interval_min` FROM `uptime_check` WHERE `id` = `uptime_hour`.`check_id`), 1);
