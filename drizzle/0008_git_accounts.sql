CREATE TABLE `git_account` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text DEFAULT 'github' NOT NULL,
	`login` text NOT NULL,
	`name` text,
	`avatar_url` text,
	`token_enc` text NOT NULL,
	`token_kind` text NOT NULL,
	`scopes` text DEFAULT '' NOT NULL,
	`oauth_client_id` text,
	`status` text DEFAULT 'ok' NOT NULL,
	`checked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
