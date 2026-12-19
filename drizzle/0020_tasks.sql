CREATE TABLE `task` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`command` text NOT NULL,
	`user` text NOT NULL,
	`app_id` text,
	`cwd` text NOT NULL,
	`schedule` text NOT NULL,
	`timeout_min` integer DEFAULT 60 NOT NULL,
	`persistent` integer DEFAULT false NOT NULL,
	`notify` text DEFAULT 'fail' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `app`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `task_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` text NOT NULL,
	`inv` text NOT NULL,
	`started_at` text,
	`finished_at` text,
	`ok` integer NOT NULL,
	`result` text NOT NULL,
	`code` integer,
	`output` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_run_inv_idx` ON `task_run` (`inv`);--> statement-breakpoint
CREATE INDEX `task_run_task_started_idx` ON `task_run` (`task_id`,`started_at`);