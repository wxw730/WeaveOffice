ALTER TABLE "documents" ADD COLUMN "collaboration_key" varchar(255);--> statement-breakpoint
UPDATE "documents" SET "collaboration_key" = "id"::text WHERE "collaboration_key" IS NULL;--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "collaboration_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "collaboration_sequence" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_collaboration_key_unique" ON "documents" USING btree ("collaboration_key");
