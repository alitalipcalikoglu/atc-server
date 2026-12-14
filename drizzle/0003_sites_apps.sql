CREATE TABLE `app` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`user` text NOT NULL,
	`dir` text NOT NULL,
	`node_version` text,
	`source` text NOT NULL,
	`deploy_key_enc` text,
	`script` text NOT NULL,
	`args` text DEFAULT '[]' NOT NULL,
	`exec_mode` text DEFAULT 'fork' NOT NULL,
	`instances` integer DEFAULT 1 NOT NULL,
	`port` integer NOT NULL,
	`env_enc` text NOT NULL,
	`recipe` text NOT NULL,
	`health_path` text,
	`health_timeout_ms` integer DEFAULT 30000 NOT NULL,
	`max_memory` text,
	`current_release` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_port_unique` ON `app` (`port`);--> statement-breakpoint
CREATE TABLE `deploy` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`actor` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`release_dir` text,
	`commit` text,
	`ref` text,
	`log` text DEFAULT '' NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `deploy_target_idx` ON `deploy` (`target_kind`,`target_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `site` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`domains` text NOT NULL,
	`kind` text NOT NULL,
	`root` text,
	`upstream` text,
	`app_id` text,
	`tls` text DEFAULT 'auto' NOT NULL,
	`spa` integer DEFAULT false NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`source` text,
	`deploy_key_enc` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `app`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `site_app_idx` ON `site` (`app_id`);