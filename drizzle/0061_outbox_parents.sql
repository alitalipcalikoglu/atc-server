CREATE INDEX `notification_outbox_event_idx` ON `notification_outbox` (`event_id`);--> statement-breakpoint
CREATE INDEX `notification_outbox_channel_idx` ON `notification_outbox` (`channel_id`);