ALTER TABLE `pet_timeline_entries` ADD `draft` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `pets` ADD `draft` integer DEFAULT false NOT NULL;