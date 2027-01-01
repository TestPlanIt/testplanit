// Structural gate: a model that belongs to a project refuses an account whose
// system access is NONE.
//
// Such an account opens no project, but it can keep rows that would grant one:
// its own role row, a group, an assignment, or a project it created. A rule
// written on those relations lets it through unless the model carries
// `@@deny('all', auth().access == 'NONE')`. The rule is easy to forget on a
// new model, and nothing else notices: the model works for everyone who
// should use it.
//
// "Belongs to a project" is read from the schema itself: a model that reaches
// `Projects` through the relations it owns (the side that holds the foreign
// key). A model that carries a project's data without such a relation is
// listed by name below.
//
// The same goes for the lists every signed-in account may read: the rule
// `auth().access != null` holds for NONE too, so a model that has it has to
// take NONE out again, in full or down to the account's own rows.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Models that hold project data without a relation that leads to Projects. */
const PROJECT_DATA_WITHOUT_A_RELATION = ["ImportMapping"];

const NONE_DENY = /@@deny\(\s*'all'\s*,\s*auth\(\)\.access\s*==\s*'NONE'\s*\)/;

/** Read allowed to every signed-in account. */
const OPEN_READ =
  /@@allow\(\s*'(?:all|[^']*\bread\b[^']*)'\s*,\s*auth\(\)\.access\s*!=\s*null\s*\)/;

/** NONE taken out of the read: outright, or except for its own rows. */
const NONE_READ_DENY =
  /@@deny\(\s*'(?:all|read[^']*)'\s*,\s*auth\(\)\.access\s*==\s*'NONE'\s*(?:&&|\))/;

/** Open lists an account with no access level may read all the same. */
const OPEN_TO_NONE: Record<string, string> = {
  AppConfig:
    "instance settings, no content; the notification card on a profile shows the default",
};

interface Model {
  name: string;
  /** Types of the relation fields this model owns. */
  owns: string[];
  rules: string[];
}

function readModels(): Map<string, Model> {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "schema.zmodel"),
    "utf8"
  );
  const blocks = [...source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)];
  const names = new Set(blocks.map((block) => block[1]));
  const models = new Map<string, Model>();
  for (const [, name, body] of blocks) {
    const owns: string[] = [];
    const rules: string[] = [];
    for (const raw of body.split("\n")) {
      const line = raw.trim();
      if (line === "" || line.startsWith("//")) continue;
      if (line.startsWith("@@")) {
        rules.push(line);
        continue;
      }
      const field = /^\w+\s+(\w+)(?:\[\])?\??\s+(.*)$/.exec(line);
      if (
        field &&
        names.has(field[1]) &&
        /@relation\([^)]*fields:/.test(field[2])
      ) {
        owns.push(field[1]);
      }
    }
    models.set(name, { name, owns, rules });
  }
  return models;
}

/** The chain of owned relations from `name` to Projects, or null. */
function pathToProjects(
  models: Map<string, Model>,
  name: string,
  seen = new Set<string>()
): string[] | null {
  if (name === "Projects") return ["Projects"];
  if (seen.has(name)) return null;
  seen.add(name);
  for (const owned of models.get(name)?.owns ?? []) {
    if (owned === name) continue;
    const rest = pathToProjects(models, owned, seen);
    if (rest) return [name, ...rest];
  }
  return null;
}

describe("models that belong to a project", () => {
  const models = readModels();

  it("reads the schema", () => {
    expect(models.size).toBeGreaterThan(100);
    expect(models.has("Projects")).toBe(true);
    expect(pathToProjects(models, "RepositoryCases")).toEqual([
      "RepositoryCases",
      "Projects",
    ]);
    expect(pathToProjects(models, "Steps")).toEqual([
      "Steps",
      "RepositoryCases",
      "Projects",
    ]);
    expect(pathToProjects(models, "Roles")).toBeNull();
  });

  it("refuse an account with system access NONE", () => {
    const missing: string[] = [];
    for (const model of models.values()) {
      const chain = pathToProjects(models, model.name);
      if (!chain) continue;
      if (!model.rules.some((rule) => NONE_DENY.test(rule))) {
        missing.push(`${model.name} (${chain.join(" > ")})`);
      }
    }
    expect(
      missing,
      "add @@deny('all', auth().access == 'NONE') to each model listed"
    ).toEqual([]);
  });

  it("refuse it too when they hold project data without a relation", () => {
    for (const name of PROJECT_DATA_WITHOUT_A_RELATION) {
      const model = models.get(name);
      expect(model, `${name} is still a model`).toBeDefined();
      expect(
        pathToProjects(models, name),
        `${name} now has a relation to Projects: take it off this list`
      ).toBeNull();
      expect(
        model!.rules.some((rule) => NONE_DENY.test(rule)),
        `${name} carries the NONE deny`
      ).toBe(true);
    }
  });

  it("take NONE out again when every signed-in account may read them", () => {
    const missing: string[] = [];
    for (const model of models.values()) {
      if (!model.rules.some((rule) => OPEN_READ.test(rule))) continue;
      if (model.name in OPEN_TO_NONE) continue;
      if (!model.rules.some((rule) => NONE_READ_DENY.test(rule))) {
        missing.push(model.name);
      }
    }
    expect(
      missing,
      "add a deny for auth().access == 'NONE' to each model listed, or list it with its reason"
    ).toEqual([]);

    for (const name of Object.keys(OPEN_TO_NONE)) {
      const model = models.get(name);
      expect(model, `${name} is still a model`).toBeDefined();
      expect(
        model!.rules.some((rule) => OPEN_READ.test(rule)),
        `${name} is still open to every signed-in account: otherwise take it off the list`
      ).toBe(true);
    }
  });
});

// A field marked @omit is only left out by default: whoever may read the row
// can still select it. A secret needs a field rule as well.
describe("fields hidden by default", () => {
  /** Hidden for size or noise, not secrecy; readable by whoever reads the row. */
  const NOT_SECRET: Record<string, string> = {
    "Passkey.userHandle": "an identifier the owner's own device holds",
    "Passkey.counter": "a sign-in counter",
    "WebhookConfig.url": "set and read by the project's own administrators",
  };

  const source = fs.readFileSync(
    path.join(__dirname, "..", "schema.zmodel"),
    "utf8"
  );
  const hidden: Array<{ field: string; line: string }> = [];
  for (const [, model, body] of source.matchAll(
    /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm
  )) {
    for (const line of body.split("\n")) {
      const field = /^\s+(\w+)\s+\S+.*@omit\b/.exec(line)?.[1];
      if (field) hidden.push({ field: `${model}.${field}`, line });
    }
  }

  it("carry a rule for who may read them", () => {
    expect(hidden.length).toBeGreaterThan(10);
    const open = hidden
      .filter(({ line }) => !/@deny\(\s*'read'/.test(line))
      .map(({ field }) => field)
      .filter((field) => !(field in NOT_SECRET));
    expect(
      open,
      "add @deny('read', ...) to each field listed, or list it with its reason"
    ).toEqual([]);
  });

  it("are still on the list of exceptions for a reason", () => {
    const fields = new Set(hidden.map(({ field }) => field));
    for (const field of Object.keys(NOT_SECRET)) {
      expect(fields.has(field), `${field} is still hidden by default`).toBe(
        true
      );
    }
  });
});
