CREATE TABLE `deploy_recovery` (
	`app_id` text PRIMARY KEY NOT NULL,
	`release_dir` text NOT NULL,
	`previous` text,
	`switched` integer NOT NULL,
	`was_running` integer NOT NULL,
	`state` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_at` text NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `app`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `app` ADD `health_code` integer;--> statement-breakpoint
ALTER TABLE `app` ADD `backup_before_deploy` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `deploy` ADD `switched_at` text;--> statement-breakpoint
ALTER TABLE `deploy` ADD `was_running` integer;--> statement-breakpoint
ALTER TABLE `deploy` ADD `db_change` text;