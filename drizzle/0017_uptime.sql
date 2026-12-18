CREATE TABLE `uptime_check` (
	`id` text PRIMARY KEY NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`url` text NOT NULL,
	`interval_min` integer DEFAULT 5 NOT NULL,
	`timeout_ms` integer DEFAULT 10000 NOT NULL,
	`expect_status` integer,
	`keyword` text,
	`enabled` integer DEFAULT true NOT NULL,
	`state` text DEFAULT 'unknown' NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`since` text,
	`last_at` text,
	`last_status` integer,
	`last_ms` integer,
	`last_error` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `uptime_sample` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`check_id` text NOT NULL,
	`at` text NOT NULL,
	`ok` integer NOT NULL,
	`ms` integer NOT NULL,
	`status` integer,
	FOREIGN KEY (`check_id`) REFERENCES `uptime_check`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `uptime_sample_check_at_idx` ON `uptime_sample` (`check_id`,`at`);--> statement-breakpoint
CREATE INDEX `uptime_sample_at_idx` ON `uptime_sample` (`at`);