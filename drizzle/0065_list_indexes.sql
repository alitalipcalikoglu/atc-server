DROP INDEX `audit_log_actor_idx`;--> statement-breakpoint
CREATE INDEX `audit_log_actor_idx` ON `audit_log` (`actor`,`at`,`id`);--> statement-breakpoint
DROP INDEX `deploy_target_idx`;--> statement-breakpoint
CREATE INDEX `deploy_target_idx` ON `deploy` (`target_kind`,`target_id`,`id`);--> statement-breakpoint
CREATE INDEX `login_attempt_at_idx` ON `login_attempt` (`at`);