CREATE TABLE "SearchSettings" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"fallbackChannelId" varchar(32),
	"fallbackEnabled" boolean DEFAULT false NOT NULL,
	"primaryChannelId" varchar(32),
	"revision" integer DEFAULT 0 NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL,
	"updatedBy" uuid
);
--> statement-breakpoint
ALTER TABLE "SearchSettings" ADD CONSTRAINT "SearchSettings_updatedBy_User_id_fk" FOREIGN KEY ("updatedBy") REFERENCES "public"."User"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "SearchChannel" (
	"credentialRef" uuid,
	"credentialSource" varchar DEFAULT 'dedicated' NOT NULL,
	"credentialVersion" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"encryptedCredentials" text,
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"publicConfig" json DEFAULT '{}' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"testDurationMs" integer,
	"testErrorCode" varchar(64),
	"testStatus" varchar,
	"testedAt" timestamp,
	"testedCredentialVersion" integer,
	"testedRevision" integer
);
--> statement-breakpoint
ALTER TABLE "SearchChannel" ADD CONSTRAINT "SearchChannel_credentialRef_ModelProviderPlugin_id_fk" FOREIGN KEY ("credentialRef") REFERENCES "public"."ModelProviderPlugin"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "SearchCallRecord" (
	"actualProvider" varchar(64),
	"attempt" integer NOT NULL,
	"channelId" varchar(32),
	"createdAt" timestamp DEFAULT now() NOT NULL,
	"durationMs" integer NOT NULL,
	"errorCode" varchar(64),
	"externalRequests" integer,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lane" varchar(32) NOT NULL,
	"policyRevision" integer NOT NULL,
	"resultCount" integer NOT NULL,
	"runId" varchar(64) NOT NULL,
	"status" varchar NOT NULL,
	"toolCallId" varchar(128)
);
--> statement-breakpoint
CREATE INDEX "SearchCallRecord_created_idx" ON "SearchCallRecord" ("createdAt");
