UPDATE `labels` SET `shortcut` = 'q' WHERE `id` = 'none';
--> statement-breakpoint
UPDATE `labels` SET `shortcut` = 'w' WHERE `id` = 'leaf';
--> statement-breakpoint
UPDATE `labels` SET `shortcut` = 'e' WHERE `id` = 'stem';
--> statement-breakpoint
UPDATE `labels` SET `shortcut` = 'r' WHERE `id` = 'root';
--> statement-breakpoint
UPDATE `labels` SET `shortcut` = 't' WHERE `id` = 'petiole';
--> statement-breakpoint
PRAGMA optimize;
