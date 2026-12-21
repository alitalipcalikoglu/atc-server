ALTER TABLE `backup_run` ADD `parent_id` integer;--> statement-breakpoint
CREATE INDEX `backup_run_snapshot_idx` ON `backup_run` (`snapshot_id`);--> statement-breakpoint
CREATE INDEX `backup_run_parent_idx` ON `backup_run` (`parent_id`);