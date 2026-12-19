ALTER TABLE `uptime_check` ADD `url_custom` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `uptime_check` ADD `target_on` integer DEFAULT true NOT NULL;--> statement-breakpoint
-- an address that differs from the target's own was set by the user: keep it
UPDATE `uptime_check` SET `url_custom` = 1 WHERE `target_kind` = 'app' AND `url` <> (SELECT 'http://127.0.0.1:' || a.`port` || coalesce(a.`health_path`, '/') FROM `app` a WHERE a.`id` = `uptime_check`.`target_id`);--> statement-breakpoint
UPDATE `uptime_check` SET `url_custom` = 1 WHERE `target_kind` = 'site' AND `url` <> (SELECT (CASE WHEN s.`tls` = 'none' THEN 'http' ELSE 'https' END) || '://' || json_extract(s.`domains`, '$[0]') || '/' FROM `site` s WHERE s.`id` = `uptime_check`.`target_id`);
