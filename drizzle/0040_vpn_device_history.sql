ALTER TABLE `vpn_device` ADD `last_handshake_at` text;--> statement-breakpoint
ALTER TABLE `vpn_device` ADD `rx_total` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `vpn_device` ADD `tx_total` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `vpn_device` ADD `rx_seen` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `vpn_device` ADD `tx_seen` integer DEFAULT 0 NOT NULL;