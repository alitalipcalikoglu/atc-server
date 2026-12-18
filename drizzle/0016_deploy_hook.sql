CREATE TABLE `deploy_hook` (
	`id` text PRIMARY KEY NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`secret_enc` text NOT NULL,
	`github_hook_id` integer,
	`last_at` text,
	`last_result` text,
	`last_commit` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deploy_hook_target_idx` ON `deploy_hook` (`target_kind`,`target_id`);