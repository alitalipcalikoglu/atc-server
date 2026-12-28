DROP INDEX `usage_kind_target_bucket_at_idx`;--> statement-breakpoint
DROP INDEX `usage_bucket_at_idx`;--> statement-breakpoint
CREATE INDEX `usage_time_idx` ON `usage_sample` (`bucket`,`at`,`kind`,`target`);--> statement-breakpoint
CREATE INDEX `usage_quarter_idx` ON `usage_sample` (`kind`,`target`,`at`) WHERE "usage_sample"."bucket" = '15m';