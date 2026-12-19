CREATE TABLE `usage_sample` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`bucket` text NOT NULL,
	`at` text NOT NULL,
	`cpu_pct` real NOT NULL,
	`mem_bytes` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `usage_kind_target_bucket_at_idx` ON `usage_sample` (`kind`,`target`,`bucket`,`at`);--> statement-breakpoint
CREATE INDEX `usage_bucket_at_idx` ON `usage_sample` (`bucket`,`at`);--> statement-breakpoint
INSERT INTO `usage_sample` (`kind`, `target`, `bucket`, `at`, `cpu_pct`, `mem_bytes`) SELECT 'app', `app_id`, `bucket`, `at`, `cpu_pct`, `mem_bytes` FROM `app_usage_sample`;
