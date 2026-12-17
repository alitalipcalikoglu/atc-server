CREATE TABLE `backup_repo` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`config_enc` text NOT NULL,
	`scheduled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `backup_run` ADD `repo_id` text;--> statement-breakpoint
CREATE INDEX `backup_run_kind_idx` ON `backup_run` (`kind`,`started_at`);--> statement-breakpoint
INSERT INTO `backup_repo` (`id`, `name`, `config_enc`, `scheduled`, `created_at`, `updated_at`)
SELECT 'main', '', json_extract(`value`, '$'), 1, `updated_at`, `updated_at` FROM `setting` WHERE `key` = 'backup_repo_enc';
--> statement-breakpoint
UPDATE `backup_run` SET `repo_id` = 'main' WHERE EXISTS (SELECT 1 FROM `backup_repo` WHERE `id` = 'main');
--> statement-breakpoint
DELETE FROM `setting` WHERE `key` = 'backup_repo_enc';
