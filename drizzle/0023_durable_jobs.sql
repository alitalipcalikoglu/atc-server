CREATE TABLE `job` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`error` text,
	`result` text,
	`dropped` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `job_started_idx` ON `job` (`started_at`);--> statement-breakpoint
CREATE INDEX `job_status_idx` ON `job` (`status`);--> statement-breakpoint
CREATE TABLE `job_line` (
	`job_id` text NOT NULL,
	`seq` integer NOT NULL,
	`line` text NOT NULL,
	PRIMARY KEY(`job_id`, `seq`),
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `job_queue` (
	`key` text PRIMARY KEY NOT NULL,
	`handler` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` text NOT NULL
);
