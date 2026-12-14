CREATE TABLE `metric_sample` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`bucket` text NOT NULL,
	`cpu_pct` real NOT NULL,
	`mem_used` integer NOT NULL,
	`mem_total` integer NOT NULL,
	`swap_used` integer NOT NULL,
	`load1` real NOT NULL,
	`net_rx` integer NOT NULL,
	`net_tx` integer NOT NULL,
	`disk_read` integer NOT NULL,
	`disk_write` integer NOT NULL,
	`processes` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `metric_sample_bucket_at_idx` ON `metric_sample` (`bucket`,`at`);