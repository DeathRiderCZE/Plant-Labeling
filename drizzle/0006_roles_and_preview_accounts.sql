CREATE TABLE `app_users` (
	`user_id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`role` text DEFAULT 'annotator' NOT NULL,
	`is_preview` integer DEFAULT false NOT NULL,
	`preview_token` text,
	`active` integer DEFAULT true NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`last_seen_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "app_users_role_check" CHECK (`role` IN ('admin', 'reviewer', 'annotator'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_app_users_email` ON `app_users` (`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_app_users_preview_token` ON `app_users` (`preview_token`);
--> statement-breakpoint
CREATE INDEX `idx_app_users_role_active` ON `app_users` (`role`,`active`);
--> statement-breakpoint
PRAGMA optimize;
