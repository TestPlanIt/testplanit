-- Existing installs get the AI-Generated case state once, switched off and in
-- every project. An install that has ever marked a state for AI drafts, or
-- already has a case state with that name, keeps its own choice. A fresh
-- install has no workflows yet and gets the state from the seed.
WITH ai_state AS (
  INSERT INTO "Workflows" ("order", "name", "iconId", "colorId", "isEnabled", "isDefault", "workflowType", "scope", "requiresReview", "isAiDraft")
  SELECT 0, 'AI-Generated', i."id", c."id", false, false, 'NOT_STARTED'::"WorkflowType", 'CASES'::"WorkflowScope", false, true
  FROM "FieldIcon" i
  CROSS JOIN "Color" c
  JOIN "ColorFamily" f ON f."id" = c."colorFamilyId"
  WHERE i."name" = 'bot'
    AND f."name" = 'Blue'
    AND c."order" = 3
    AND EXISTS (SELECT 1 FROM "Workflows" WHERE "scope" = 'CASES')
    AND NOT EXISTS (SELECT 1 FROM "Workflows" WHERE "isAiDraft")
    AND NOT EXISTS (SELECT 1 FROM "Workflows" WHERE "scope" = 'CASES' AND "name" = 'AI-Generated')
  RETURNING "id"
)
INSERT INTO "ProjectWorkflowAssignment" ("workflowId", "projectId")
SELECT a."id", p."id"
FROM ai_state a
CROSS JOIN "Projects" p
WHERE NOT p."isDeleted";
