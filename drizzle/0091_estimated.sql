ALTER TABLE `uptime_check` ADD `estimated_until` text;--> statement-breakpoint
UPDATE `uptime_check` SET `estimated_until` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM `uptime_hour` WHERE `check_id` = `uptime_check`.`id`)
	OR EXISTS (SELECT 1 FROM `uptime_sample` WHERE `check_id` = `uptime_check`.`id`);
