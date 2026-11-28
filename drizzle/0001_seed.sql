INSERT INTO "match" ("id", "name") VALUES ('match-1001', 'India vs Australia') ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "provider_match" ("provider", "provider_match_id", "match_id") VALUES
  ('provider-a', 'a-match-1001', 'match-1001'),
  ('provider-b', 'b-match-1001', 'match-1001')
ON CONFLICT DO NOTHING;
