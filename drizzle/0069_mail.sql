CREATE TABLE `mail_account` (
	`address` text PRIMARY KEY NOT NULL,
	`domain` text NOT NULL,
	`password_hash` text NOT NULL,
	`quota_mb` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`domain`) REFERENCES `mail_domain`(`domain`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mail_account_domain_idx` ON `mail_account` (`domain`);--> statement-breakpoint
CREATE TABLE `mail_alias` (
	`source` text PRIMARY KEY NOT NULL,
	`domain` text NOT NULL,
	`target` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`domain`) REFERENCES `mail_domain`(`domain`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mail_alias_domain_idx` ON `mail_alias` (`domain`);--> statement-breakpoint
CREATE TABLE `mail_domain` (
	`domain` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL
);
