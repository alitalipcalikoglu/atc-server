CREATE TABLE `vpn_device` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`public_key` text NOT NULL,
	`psk_enc` text NOT NULL,
	`address` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vpn_device_address_idx` ON `vpn_device` (`address`);--> statement-breakpoint
CREATE TABLE `vpn_rule` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`devices` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vpn_rule_target_idx` ON `vpn_rule` (`kind`,`target`);