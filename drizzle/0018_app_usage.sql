CREATE TABLE `app_usage_sample` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`app_id` text NOT NULL,
	`bucket` text NOT NULL,
	`at` text NOT NULL,
	`cpu_pct` real NOT NULL,
	`mem_bytes` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `app`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `app_usage_app_bucket_at_idx` ON `app_usage_sample` (`app_id`,`bucket`,`at`);--> statement-breakpoint
CREATE INDEX `app_usage_bucket_at_idx` ON `app_usage_sample` (`bucket`,`at`);