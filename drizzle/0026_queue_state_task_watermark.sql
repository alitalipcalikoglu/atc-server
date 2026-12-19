ALTER TABLE `job_queue` ADD `status` text DEFAULT 'waiting' NOT NULL;--> statement-breakpoint
ALTER TABLE `job_queue` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `job_queue` ADD `next_at` text;--> statement-breakpoint
ALTER TABLE `job_queue` ADD `last_error` text;--> statement-breakpoint
ALTER TABLE `task` ADD `collected_until` text;--> statement-breakpoint
UPDATE `task` SET `collected_until` = (SELECT max(`finished_at`) FROM `task_run` WHERE `task_run`.`task_id` = `task`.`id`);
