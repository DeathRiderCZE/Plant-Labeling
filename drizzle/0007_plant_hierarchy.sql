CREATE TABLE `plant_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`file_id` text NOT NULL,
	`name` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`highlight_boundary` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`file_id`) REFERENCES `point_cloud_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_plant_instances_file_order` ON `plant_instances` (`file_id`,`sort_order`);
--> statement-breakpoint
CREATE TABLE `plant_parts` (
	`id` text PRIMARY KEY NOT NULL,
	`plant_id` text NOT NULL,
	`file_id` text NOT NULL,
	`label_id` text NOT NULL,
	`name` text NOT NULL,
	`point_indices_json` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`plant_id`) REFERENCES `plant_instances`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`file_id`) REFERENCES `point_cloud_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_plant_parts_file_plant_order` ON `plant_parts` (`file_id`,`plant_id`,`sort_order`);
--> statement-breakpoint
PRAGMA optimize;
