CREATE TABLE `workspace_cleanup` (
	`server_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`workspace_root` text NOT NULL,
	`image` text NOT NULL,
	`attempt_id` text NOT NULL,
	`provider_id` text,
	`phase` text NOT NULL,
	`next_retry_at` integer,
	FOREIGN KEY (`server_id`) REFERENCES `opensandbox_server`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_cleanup_identity` ON `workspace_cleanup` (`server_id`,`workspace_id`);--> statement-breakpoint
ALTER TABLE `sandbox_pool` ADD `default_max_sandboxes` integer;