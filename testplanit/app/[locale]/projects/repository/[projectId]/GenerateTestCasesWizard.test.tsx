/**
 * INT-06 wizard plumbing tests.
 *
 * The wizard is 5,400+ lines of React with deeply-nested useState + form +
 * streaming logic and many ZenStack/integration dependencies. Spinning up a
 * full Testing-Library render harness would require mocking ~30 modules and
 * still wouldn't reach the preview UI deterministically (the cards only
 * render after a multi-step interaction).
 *
 * Instead, this test file performs structural / contract checks:
 *   1. The wizard source contains the admin-gated toggle (defense in depth on
 *      top of the API admin gate).
 *   2. All four LLM fetch sites thread `includeParameters` into the POST body.
 *   3. The parser warnings setter is wired and reset between generations.
 *
 * The behavioral coverage (toggle visible to admins, body threading, dataset
 * truncation rendering) is exercised end-to-end by the Playwright spec at
 * e2e/tests/llm/generate-cases-with-parameters.spec.ts. The route layer's
 * threading is already covered by route.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WIZARD_PATH = path.join(__dirname, "GenerateTestCasesWizard.tsx");

function readWizard(): string {
  return readFileSync(WIZARD_PATH, "utf8");
}

describe("GenerateTestCasesWizard — INT-06 plumbing", () => {
  it("declares the includeParameters state with default false (D-10 opt-in)", () => {
    const src = readWizard();
    expect(src).toMatch(
      /const \[includeParameters, setIncludeParameters\] = useState\(false\)/
    );
  });

  it("derives isAdmin from the session.user.access pattern (canonical admin check)", () => {
    const src = readWizard();
    expect(src).toMatch(
      /const isAdmin = session\?\.user\?\.access === "ADMIN"/
    );
  });

  it("renders the include-parameters toggle ONLY when isAdmin is truthy", () => {
    const src = readWizard();
    // The conditional render must reference both isAdmin and the testid.
    expect(src).toMatch(
      /\{isAdmin &&[\s\S]*?data-testid="include-parameters-toggle"/
    );
  });

  it("threads includeParameters into the stream POST body (single-shot path)", () => {
    const src = readWizard();
    // The stream fetch body must include `includeParameters` alongside
    // `autoGenerateTags`.
    const streamFetchIdx = src.indexOf(
      'apiFetch("/api/llm/generate-test-cases/stream"'
    );
    expect(streamFetchIdx).toBeGreaterThan(-1);
    const streamSnippet = src.slice(streamFetchIdx, streamFetchIdx + 1500);
    expect(streamSnippet).toMatch(/autoGenerateTags,\s*\n\s*includeParameters/);
  });

  it("threads includeParameters into the expand POST body", () => {
    const src = readWizard();
    const expandFetchIdx = src.indexOf('"/api/llm/generate-test-cases/expand"');
    expect(expandFetchIdx).toBeGreaterThan(-1);
    const expandSnippet = src.slice(expandFetchIdx, expandFetchIdx + 1500);
    // The expand call reads its payload from `expandPayloadRef` so a single
    // card can be retried; both flags must still travel together.
    expect(expandSnippet).toMatch(
      /autoGenerateTags: payload\.autoGenerateTags,\s*\n\s*includeParameters: payload\.includeParameters,/
    );
  });

  it("threads includeParameters into the outline POST body (accepted-but-ignored)", () => {
    const src = readWizard();
    const outlineFetchIdx = src.indexOf(
      '"/api/llm/generate-test-cases/outline"'
    );
    expect(outlineFetchIdx).toBeGreaterThan(-1);
    const outlineSnippet = src.slice(outlineFetchIdx, outlineFetchIdx + 1500);
    expect(outlineSnippet).toMatch(/includeParameters,?\s*\n/);
  });

  it("threads includeParameters into the URL-job submit POST body", () => {
    const src = readWizard();
    const urlFetchIdx = src.indexOf('"/api/llm/generate-from-url/submit"');
    expect(urlFetchIdx).toBeGreaterThan(-1);
    const urlSnippet = src.slice(urlFetchIdx, urlFetchIdx + 1500);
    expect(urlSnippet).toMatch(
      /includeParameters: includeParameters \|\| undefined/
    );
  });

  it("threads issueRef into the outline POST body so linked cases become context", () => {
    const src = readWizard();
    // Built only for issue sources; the milestone flow adds the internal
    // Issue.id, which matches exactly even for manual (un-synced) issues.
    expect(src).toMatch(
      /const issueRefPayload =\s*\n\s*sourceType === "issue" && selectedIssue/
    );
    expect(src).toMatch(
      /\.\.\.\(seedIssue\?\.issueId \? \{ issueId: seedIssue\.issueId \} : \{\}\)/
    );
    const outlineFetchIdx = src.indexOf(
      '"/api/llm/generate-test-cases/outline"'
    );
    expect(outlineFetchIdx).toBeGreaterThan(-1);
    expect(src.slice(outlineFetchIdx, outlineFetchIdx + 1500)).toMatch(
      /\.\.\.\(issueRefPayload \? \{ issueRef: issueRefPayload \} : \{\}\)/
    );
  });

  it("captures parser warnings from parseAndValidateTestCases and resets between generations", () => {
    const src = readWizard();
    // The parser callsite destructures `warnings` alongside `testCases`.
    expect(src).toMatch(
      /warnings:\s*pageWarnings\s*,?\s*\}\s*=\s*parseAndValidateTestCases/
    );
    // The reset happens at the top of a fresh `generateTestCases` invocation.
    expect(src).toMatch(/setLlmWarnings\(\[\]\)/);
  });

  it("renders the parameters and starter-dataset preview sections with data-testids", () => {
    const src = readWizard();
    expect(src).toContain('data-testid="wizard-preview-parameters-section"');
    expect(src).toContain('data-testid="wizard-preview-dataset-section"');
    expect(src).toContain('data-testid="wizard-preview-parameter-chip"');
    expect(src).toContain('data-testid="wizard-preview-warning"');
  });

  it("references the new i18n keys for the toggle label, help, and warning copy", () => {
    const src = readWizard();
    expect(src).toContain("generateTestCases.includeParametersLabel");
    expect(src).toContain("generateTestCases.includeParametersHelp");
    expect(src).toContain("generateTestCases.parametersSection");
    expect(src).toContain("generateTestCases.starterDatasetSection");
    expect(src).toContain("generateTestCases.datasetTruncatedWarning");
  });
});

describe("GenerateTestCasesWizard — seeded-launch header", () => {
  it("hides the folder-context tip when the launch is seeded (no folder to select)", () => {
    const src = readWizard();
    // "Make sure you have selected the correct folder" is advice only a
    // repository launch can act on — seeded launches (milestone rows, gap
    // report rows) never select a folder, the per-issue destination folder
    // is created at import. The alert must be gated on !isSeeded.
    // Both the info tip and the empty-context warning sit inside that gate.
    expect(src).toMatch(
      /\{!isSeeded &&\s*\([\s\S]{0,400}?folderContextEmpty[\s\S]{0,1600}?folderContextTip/
    );
  });
});

describe("GenerateTestCasesWizard — case-field eligibility", () => {
  it("filters the template caseFields query to enabled, non-deleted fields", () => {
    const src = readWizard();
    // The templates query must constrain caseFields to fields that are still
    // enabled and not soft-deleted so disabled/deleted fields are never
    // selectable for generation.
    expect(src).toMatch(
      /caseField:\s*\{\s*isEnabled:\s*true,\s*isDeleted:\s*false\s*\}/
    );
  });

  it("reads the TestCaseRestrictedFields add/edit permission", () => {
    const src = readWizard();
    expect(src).toMatch(
      /useProjectPermissions\(\s*projectId,\s*ApplicationArea\.TestCaseRestrictedFields\s*\)/
    );
    // Super admins bypass; everyone else needs explicit add/edit.
    expect(src).toMatch(
      /const canEditRestrictedFields =\s*\(restrictedFieldsPermissions\?\.canAddEdit \?\? false\) \|\| isAdmin/
    );
  });

  it("gates restricted fields on canEditRestrictedFields via isTemplateFieldVisible", () => {
    const src = readWizard();
    // The predicate hides disabled/deleted fields and any restricted field the
    // user lacks permission to edit.
    expect(src).toMatch(
      /const isTemplateFieldVisible = useCallback\([\s\S]*?isRestricted \|\| canEditRestrictedFields/
    );
  });

  it("seeds the field selection once per template so deselections survive step changes", () => {
    const src = readWizard();
    // The auto-select-all effect re-runs on every `currentStep` change and on
    // every `templates` identity change. Without the per-template seed guard it
    // re-checks every field after the user advances past the template step, so
    // generation silently includes fields the user unselected.
    expect(src).toMatch(
      /const seededFieldsTemplateIdRef = useRef<number \| null>\(null\)/
    );
    expect(src).toMatch(
      /seededFieldsTemplateIdRef\.current !== selectedTemplateId\s*\)\s*\{/
    );
    // resetWizard must release the seed — it re-selects the same default
    // template id, which would otherwise leave the selection empty.
    const resetIdx = src.indexOf("const resetWizard = () => {");
    expect(resetIdx).toBeGreaterThan(-1);
    expect(src.slice(resetIdx, resetIdx + 2500)).toMatch(
      /seededFieldsTemplateIdRef\.current = null/
    );
    // The restore path sets selectedFieldIds explicitly, so it must claim the
    // seed to keep the effect from overwriting it.
    const restoreIdx = src.indexOf("const restoreTemplateFromResult =");
    expect(restoreIdx).toBeGreaterThan(-1);
    expect(src.slice(restoreIdx, restoreIdx + 1500)).toMatch(
      /seededFieldsTemplateIdRef\.current = resultTemplateId/
    );
  });

  it("seeds the selection from the per-template generation defaults", () => {
    const src = readWizard();
    // The templates query must fetch the admin-configured default flag.
    expect(src).toMatch(/generateDefaultEnabled:\s*true,/);
    // Seeding selects default-enabled fields plus required fields — required
    // fields can never be deselected, so a default-off required field must
    // still start checked.
    expect(src).toMatch(
      /cf\.generateDefaultEnabled !== false \|\| cf\.caseField\.isRequired/
    );
    // A loaded template whose fields are all default-off must still claim the
    // seed; keying the guard on the selection size would let a templates
    // refetch wipe the user's manual selections.
    expect(src).toMatch(/if \(visibleFields\.length > 0\)/);
  });

  it("sends the deselected field names so the prompt can forbid them", () => {
    const src = readWizard();
    // Only visible-but-unchecked fields are named — hidden fields must not leak
    // into the prompt.
    expect(src).toMatch(
      /const excludedFieldNamesFor = useCallback\([\s\S]*?\.filter\(isTemplateFieldVisible\)[\s\S]*?!fieldIds\.has\(cf\.caseFieldId\)/
    );
    // Both template payloads (expand path and URL-stream path) must carry it.
    expect(src).toMatch(
      /excludedFields: excludedFieldNamesFor\(template, selectedFieldIds\)/
    );
    expect(src).toMatch(
      /excludedFields: excludedFieldNamesFor\(template, fieldIds\)/
    );
  });

  it("applies the visibility filter to selection, auto-select, and restore paths", () => {
    const src = readWizard();
    // Only visible fields are ever added to selectedFieldIds or rendered in
    // the field-selection list.
    const matches = src.match(/\.filter\(isTemplateFieldVisible\)/g) ?? [];
    // field-selection list + selectAllFields + auto-select effect + sanitizer
    // + restoreTemplateFromResult.
    expect(matches.length).toBeGreaterThanOrEqual(4);
  });
});

describe("en-US.json — INT-06 i18n keys", () => {
  it("contains all new generateTestCases keys", () => {
    const en = JSON.parse(
      readFileSync(
        path.join(
          __dirname,
          "..",
          "..",
          "..",
          "..",
          "..",
          "messages",
          "en-US.json"
        ),
        "utf8"
      )
    );
    const ns = en.repository.generateTestCases;
    expect(typeof ns.includeParametersLabel).toBe("string");
    expect(typeof ns.includeParametersHelp).toBe("string");
    expect(typeof ns.parametersSection).toBe("string");
    expect(typeof ns.starterDatasetSection).toBe("string");
    expect(typeof ns.datasetTruncatedWarning).toBe("string");
    expect(typeof ns.datasetCappedWarning).toBe("string");
    expect(typeof ns.invalidParameterWarning).toBe("string");
    expect(typeof ns.datasetMoreRows).toBe("string");
    expect(typeof ns.parameterChipSensitive).toBe("string");
  });
});

describe("GenerateTestCasesWizard — stage selected cases", () => {
  it("offers Stage only when the wizard has a folder and was not seeded", () => {
    const src = readWizard();
    expect(src).toMatch(/const canStage = folderId > 0 && !seedIssue;/);
    expect(src).toMatch(
      /\{isLastStep && canStage && \([\s\S]*?data-testid="generate-stage-button"/
    );
  });

  it("stages through the server action with the same field mappings and issue link as the import", () => {
    const src = readWizard();
    const stageIdx = src.indexOf("await stageGeneratedTestCases({");
    expect(stageIdx).toBeGreaterThan(-1);
    const stageSnippet = src.slice(stageIdx, stageIdx + 1500);
    expect(stageSnippet).toMatch(
      /fieldMappings: selectedFieldMappingsFor\(selectedTemplate\)/
    );
    expect(stageSnippet).toMatch(/issue: sourceIssueLink\(\)/);
    const importIdx = src.indexOf("await importGeneratedTestCases({");
    expect(importIdx).toBeGreaterThan(-1);
    expect(src.slice(importIdx - 200, importIdx)).toMatch(
      /const fieldMappings = selectedFieldMappingsFor\(selectedTemplate\);\s*\n\s*const issue = sourceIssueLink\(\);/
    );
  });

  it("re-reads the staged-case queries after staging, since the action bypasses the hooks", () => {
    const src = readWizard();
    expect(src).toMatch(/invalidateStagedCaseQueries\(queryClient\);/);
  });

  it("resumes the chosen action from the unsaved-edits dialog", () => {
    const src = readWizard();
    expect(src).toMatch(
      /const handleImportClick = \(\) => handleFinishClick\("import"\);/
    );
    expect(src).toMatch(
      /const handleStageClick = \(\) => handleFinishClick\("stage"\);/
    );
    expect(src).toMatch(/runFinishAction\(pendingFinishAction, savedEdits\)/);
    // The finish runs on the cases the saves returned, never on a timer.
    expect(src).not.toMatch(/setTimeout\(\(\) => \{\s*runFinishAction/);
    expect(src).toMatch(/unsavedEdits\.discardAndStage/);
    expect(src).toMatch(/unsavedEdits\.saveAllAndStage/);
  });

  it("holds navigation and the footer while staging, as it does while importing", () => {
    const src = readWizard();
    expect(src).toMatch(/const isFinishing = isImporting \|\| isStaging;/);
    expect(src).toMatch(/isImporting=\{isFinishing\}/);
    expect(src).not.toMatch(/disabled=\{isImporting\}/);
  });

  it("references the staging i18n keys, which exist in en-US.json", () => {
    const src = readWizard();
    const en = JSON.parse(
      readFileSync(
        path.join(
          __dirname,
          "..",
          "..",
          "..",
          "..",
          "..",
          "messages",
          "en-US.json"
        ),
        "utf8"
      )
    );
    const ns = en.repository.generateTestCases;
    for (const key of [
      "stage",
      "stageDescription",
      "success.staged",
      "errors.stageFailed",
      "errors.noTestCasesSelectedForStage",
      "unsavedEdits.saveAllAndStage",
      "unsavedEdits.discardAndStage",
    ]) {
      expect(src).toContain(`generateTestCases.${key}`);
      const value = key.split(".").reduce((o, k) => o?.[k], ns);
      expect(typeof value).toBe("string");
    }
  });
});

describe("GenerateTestCasesWizard — outline review cards", () => {
  it("keeps one copy of the generated cases, so a saved edit shows on its card", () => {
    const src = readWizard();
    expect(src).not.toMatch(/expandedCases/i);
    expect(src).toMatch(
      /next\[i\] = \{ \.\.\.next\[i\], status: "done", caseId: tc\.id \};/
    );
    expect(src).toMatch(
      /const tc = outline\.caseId\s*\? generatedTestCases\.find\(\s*\(c\) => c\.id === outline\.caseId\s*\)/
    );
  });

  it("imports and stages the cases in the order the cards are listed", () => {
    const src = readWizard();
    for (const list of ["testCasesToImport", "testCasesToStage"]) {
      expect(src).toMatch(
        new RegExp(
          `const ${list} = casesInOutlineOrder\\(\\s*generatedTestCases,\\s*caseOutlines\\s*\\)`
        )
      );
    }
  });
});

describe("GenerateTestCasesWizard — error wording", () => {
  const enLlmErrors = () =>
    JSON.parse(
      readFileSync(
        path.join(
          __dirname,
          "..",
          "..",
          "..",
          "..",
          "..",
          "messages",
          "en-US.json"
        ),
        "utf8"
      )
    ).repository.generateTestCases.errors.llm;

  it("suggests only what en-US.json has a text for", () => {
    const map = /const suggestionKeyMap[^=]*= \{([\s\S]*?)\n      \};/.exec(
      readWizard()
    );
    expect(map).not.toBeNull();
    const keys = new Set(
      Array.from(map![1].matchAll(/"([A-Za-z]+)"/g), (match) => match[1])
    );
    expect(keys.size).toBeGreaterThan(0);

    const texts = enLlmErrors().suggestions;
    for (const key of keys) {
      expect(typeof texts[key], `suggestions.${key}`).toBe("string");
    }
  });

  it("words a refusal as a missing permission in every flow, under the generic title", () => {
    const src = readWizard();
    const PERMISSION_TEXT =
      /t\(\s*`\$\{llmErrorTranslationKey\}\.projectNotFound\.message` as any\s*\)/
        .source;

    // Outline: the answer is passed on whole, so its `code` reaches the
    // classifier, which gives this code its own message and no server detail.
    expect(src).toMatch(
      /if \(!outlineRes\.ok\) \{[\s\S]{0,400}?JSON\.stringify\(\{\s*\.\.\.errData,/
    );
    expect(src).toMatch(
      /case "project_not_found":(?:\s*\/\/[^\n]*\n)*\s*message = t\(`\$\{baseKey\}\.projectNotFound\.message`/
    );
    expect(src).not.toContain("projectNotFound.title");
    expect(src).toMatch(
      /if \(providerDetail && errorType !== "project_not_found"\)/
    );
    // Expand, the URL job's submit, and the URL job's pages.
    expect(src).toMatch(
      new RegExp(
        `errData\\.errorCode === "project_not_found"\\s*\\? ${PERMISSION_TEXT}`
      )
    );
    expect(src).toMatch(
      new RegExp(
        `submitData\\.errorCode === "project_not_found"\\s*\\? ${PERMISSION_TEXT}`
      )
    );
    expect(src).toMatch(
      new RegExp(
        `errorCode === "project_not_found";[\\s\\S]{0,200}?if \\(refused\\) \\{[\\s\\S]{0,120}?toast\\.error\\(\\s*${PERMISSION_TEXT}\\s*\\);\\s*break;`
      )
    );
    expect(typeof enLlmErrors().projectNotFound.message).toBe("string");
    expect(typeof enLlmErrors().genericTitle).toBe("string");
  });
});
