-- Every site under the customer Shurgard is named with "Shurgard" first
-- ("Harrow" -> "Shurgard Harrow"), so Shurgard's sites stand apart from other
-- clients' sites in the same town and "Shurgard Harrow" finds them. From now
-- on the app puts it in front whenever a Shurgard site is saved
-- (src/lib/siteNames.ts). A name that already has "Shurgard" anywhere in it
-- is left alone. Each renamed site gets a "renamed" line in the audit log.
WITH renamed AS (
  UPDATE "Site" AS s
  SET "name" = 'Shurgard ' || btrim(s."name"),
      "updatedAt" = CURRENT_TIMESTAMP
  FROM "Customer" AS c
  WHERE s."customerId" = c."id"
    AND lower(btrim(c."name")) = 'shurgard'
    AND s."name" !~* '\mshurgard\M'
    AND btrim(s."name") <> ''
  RETURNING s."id", s."name"
)
INSERT INTO "ActivityLog" ("entity", "entityId", "action", "diff")
SELECT
  'Site',
  r."id"::text,
  'renamed',
  jsonb_build_object(
    'name',
    jsonb_build_object('from', substr(r."name", 10), 'to', r."name")
  )
FROM renamed AS r;
