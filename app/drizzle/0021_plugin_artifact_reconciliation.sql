ALTER TABLE "plugin_operations" ADD COLUMN "artifact_id" uuid;--> statement-breakpoint
ALTER TABLE "plugin_operations" ADD CONSTRAINT "plugin_operations_artifact_id_plugin_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."plugin_artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plugin_submissions_artifact_id_index" ON "plugin_submissions" USING btree ("artifact_id");--> statement-breakpoint
ALTER TABLE "plugin_operations" ADD CONSTRAINT "plugin_operations_kind_artifact_id_unique" UNIQUE("kind","artifact_id");