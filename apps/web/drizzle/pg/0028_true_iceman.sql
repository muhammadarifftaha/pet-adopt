ALTER TABLE "pet_timeline_entries" ADD COLUMN "draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pets" ADD COLUMN "draft" boolean DEFAULT false NOT NULL;