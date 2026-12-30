ALTER TABLE `uptime_check` ADD `name` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- uptime checks are added by the user now: the ones made for every site and app on their own and
-- never changed go (their samples with them); a check the user changed stays, under its target's name
DELETE FROM `uptime_check` WHERE `url_custom` = 0 AND `interval_min` = 5 AND `timeout_ms` = 10000 AND `expect_status` IS NULL AND `keyword` IS NULL AND `enabled` = 1;--> statement-breakpoint
-- (the rows of a table are not taken along here: foreign keys are off while migrations run)
DELETE FROM `uptime_sample` WHERE `check_id` NOT IN (SELECT `id` FROM `uptime_check`);--> statement-breakpoint
UPDATE `uptime_check` SET `name` = coalesce((SELECT s.`name` FROM `site` s WHERE `uptime_check`.`target_kind` = 'site' AND s.`id` = `uptime_check`.`target_id`), (SELECT a.`name` FROM `app` a WHERE `uptime_check`.`target_kind` = 'app' AND a.`id` = `uptime_check`.`target_id`), `target_id`) WHERE `name` = '';
