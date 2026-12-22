-- GitHub, GitLab and Gitea number issues inside each repository. Their issues
-- were stored under the bare number ("7"), or under the key when the issue was
-- created from TestPlanIt ("group/project#7", "#7"), so issue 7 of two
-- repositories of one integration shared a row. They are now stored under
-- "<repository path>#<number>" with the path in lower case. This rewrites the
-- rows already stored.
--
-- The repository is taken from the row's own id, key or name when one is
-- already "path#number", then from the repository recorded with the issue,
-- then (GitHub and Gitea) from the issue URL. A row whose repository cannot be
-- told keeps its id. When several rows of one integration are the same tracker
-- issue, one takes the new id (a row that already has it, else one that is not
-- in the Trash, else the oldest) and the others keep theirs.
WITH parts AS (
  SELECT
    i."id",
    i."integrationId",
    i."externalId",
    i."isDeleted",
    regexp_match(i."externalId", '^([^#[:space:]]+/[^#[:space:]]+)#([0-9]+)$') AS id_ref,
    substring(i."externalId" from '^#?([0-9]+)$') AS bare_number,
    regexp_match(i."externalKey", '^([^#[:space:]]+/[^#[:space:]]+)#([0-9]+)$') AS key_ref,
    regexp_match(i."name", '^([^#[:space:]]+/[^#[:space:]]+)#([0-9]+)$') AS name_ref,
    CASE g."provider"
      WHEN 'GITLAB' THEN i."externalData"->>'_gitlab_project'
      WHEN 'GITEA' THEN (i."externalData"->>'_gitea_owner') || '/' || (i."externalData"->>'_gitea_repo')
      WHEN 'GITHUB' THEN (i."externalData"->>'_github_owner') || '/' || (i."externalData"->>'_github_repo')
    END AS data_repository,
    CASE
      WHEN g."provider" IN ('GITHUB', 'GITEA') THEN
        regexp_match(i."externalUrl", '^https?://[^/]+/([^/]+/[^/]+)/(?:issues|pull|pulls)/([0-9]+)')
    END AS url_ref
  FROM "Issue" i
  JOIN "Integration" g ON g."id" = i."integrationId"
  WHERE g."provider" IN ('GITHUB', 'GITLAB', 'GITEA')
    AND i."externalId" IS NOT NULL
),
targets AS (
  SELECT
    "id",
    "integrationId",
    "externalId",
    "isDeleted",
    CASE
      WHEN id_ref IS NOT NULL THEN lower(id_ref[1]) || '#' || id_ref[2]
      WHEN bare_number IS NULL THEN NULL
      WHEN key_ref[2] = bare_number THEN lower(key_ref[1]) || '#' || bare_number
      WHEN name_ref[2] = bare_number THEN lower(name_ref[1]) || '#' || bare_number
      WHEN data_repository ~ '^[^#[:space:]]+/[^#[:space:]]+$'
        THEN lower(data_repository) || '#' || bare_number
      WHEN url_ref[2] = bare_number THEN lower(url_ref[1]) || '#' || bare_number
    END AS target
  FROM parts
),
ranked AS (
  SELECT
    "id",
    target,
    row_number() OVER (
      PARTITION BY "integrationId", target
      ORDER BY ("externalId" = target) DESC, "isDeleted", "id"
    ) AS position
  FROM targets
  WHERE target IS NOT NULL
)
UPDATE "Issue" i
SET "externalId" = r.target
FROM ranked r
WHERE i."id" = r."id"
  AND r.position = 1
  AND i."externalId" <> r.target;
