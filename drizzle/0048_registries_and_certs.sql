CREATE TABLE `registry_account` (
	`host` text PRIMARY KEY NOT NULL,
	`user` text NOT NULL,
	`password_enc` text NOT NULL,
	`checked_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `uploaded_cert` (
	`fingerprint` text PRIMARY KEY NOT NULL,
	`names` text NOT NULL,
	`cert` text NOT NULL,
	`key_enc` text NOT NULL,
	`issuer` text NOT NULL,
	`not_before` text NOT NULL,
	`not_after` text NOT NULL,
	`created_at` text NOT NULL
);
