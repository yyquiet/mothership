ALTER TABLE "gateway_models" DROP CONSTRAINT "gateway_models_alias_unique";--> statement-breakpoint
ALTER TABLE "gateway_models" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gateway_models" ADD COLUMN "deletion_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_models_active_alias_unique" ON "gateway_models" USING btree ("alias") WHERE "gateway_models"."deleted_at" is null;