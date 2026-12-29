ALTER TABLE `push_subscription` ADD `user_id` integer REFERENCES `user`(`id`) ON DELETE cascade;--> statement-breakpoint
-- with one administrator the browsers can only be theirs
UPDATE `push_subscription` SET `user_id` = (SELECT `id` FROM `user` WHERE `role` = 'admin') WHERE (SELECT count(*) FROM `user` WHERE `role` = 'admin') = 1;
