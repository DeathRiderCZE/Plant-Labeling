CREATE TABLE `user_tool_settings` (
	`user_id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`presets_json` text NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
PRAGMA optimize;
