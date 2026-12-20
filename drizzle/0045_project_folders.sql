ALTER TABLE `app` ADD `root_dir` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `app` ADD `start_command` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `app` ADD `static_dir` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `deploy` ADD `root_dir` text DEFAULT '' NOT NULL;