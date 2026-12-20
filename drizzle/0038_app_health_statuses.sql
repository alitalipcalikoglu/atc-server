ALTER TABLE `app` ADD `health_statuses` text DEFAULT '200-399' NOT NULL;--> statement-breakpoint
-- apps made before this setting keep what their check accepted (any answer below 500); new apps get 200-399
UPDATE `app` SET `health_statuses` = '200-499';