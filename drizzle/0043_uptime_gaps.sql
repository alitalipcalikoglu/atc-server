CREATE TABLE `uptime_gap` (
	`check_id` text NOT NULL,
	`from_at` text NOT NULL,
	`to_at` text NOT NULL,
	PRIMARY KEY(`check_id`, `from_at`),
	FOREIGN KEY (`check_id`) REFERENCES `uptime_check`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `uptime_gap_to_idx` ON `uptime_gap` (`to_at`);--> statement-breakpoint
ALTER TABLE `uptime_check` ADD `measured_at` text;--> statement-breakpoint
ALTER TABLE `uptime_check` ADD `delay_ms` integer;