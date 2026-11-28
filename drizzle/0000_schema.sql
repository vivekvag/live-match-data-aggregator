CREATE TABLE "ball" (
	"match_id" text NOT NULL,
	"provider" text NOT NULL,
	"ball_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"revision" integer NOT NULL,
	"innings" integer NOT NULL,
	"over" integer NOT NULL,
	"ball" integer NOT NULL,
	"text" text NOT NULL,
	"occurred_at" timestamp with time zone,
	CONSTRAINT "ball_match_id_provider_ball_id_pk" PRIMARY KEY("match_id","provider","ball_id")
);
--> statement-breakpoint
CREATE TABLE "client_view" (
	"match_id" text PRIMARY KEY NOT NULL,
	"serving_provider" text NOT NULL,
	"status" text,
	"innings" integer,
	"runs" integer,
	"wickets" integer,
	"overs" text,
	"snapshot_occurred_at" timestamp with time zone,
	"commentary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"view_version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbound_record" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"delivery_id" text,
	"body" jsonb NOT NULL,
	"outcome" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "match" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_delivery" (
	"provider" text NOT NULL,
	"delivery_id" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_delivery_provider_delivery_id_pk" PRIMARY KEY("provider","delivery_id")
);
--> statement-breakpoint
CREATE TABLE "provider_match" (
	"provider" text NOT NULL,
	"provider_match_id" text NOT NULL,
	"match_id" text NOT NULL,
	CONSTRAINT "provider_match_provider_provider_match_id_pk" PRIMARY KEY("provider","provider_match_id")
);
--> statement-breakpoint
CREATE TABLE "snapshot" (
	"match_id" text NOT NULL,
	"provider" text NOT NULL,
	"sequence" integer NOT NULL,
	"revision" integer NOT NULL,
	"status" text NOT NULL,
	"innings" integer NOT NULL,
	"runs" integer NOT NULL,
	"wickets" integer NOT NULL,
	"overs" text NOT NULL,
	"occurred_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "snapshot_match_id_provider_pk" PRIMARY KEY("match_id","provider")
);
--> statement-breakpoint
ALTER TABLE "ball" ADD CONSTRAINT "ball_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_view" ADD CONSTRAINT "client_view_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_match" ADD CONSTRAINT "provider_match_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot" ADD CONSTRAINT "snapshot_match_id_match_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."match"("id") ON DELETE no action ON UPDATE no action;