import assert from "node:assert/strict";
import test from "node:test";
import { buildSkillInstructionsPrompt } from "../../../lib/ai/skill-prompts";

const routedNames = [
  "office-routing",
  "pdf-reading",
  "office-documents",
  "image-processing",
  "brand-design",
  "image-generation",
  "image-generation-core",
];

function entries(names: string[], disableModelInvocation = false) {
  return names.map((name) => ({ disableModelInvocation, name }));
}

/** Matches a skill ID as a whole token, so `image-generation` is not found inside `image-generation-core`. */
function mentions(prompt: string, name: string): boolean {
  return new RegExp(`(?<![a-z0-9-])${name}(?![a-z0-9-])`).test(prompt);
}

test("task routing only advertises automatically available skills", () => {
  const selections = [
    [],
    ["office-routing"],
    ["pdf-reading", "office-documents"],
    ["image-processing"],
    ["brand-design", "image-generation-core"],
    ["image-generation", "image-generation-core"],
    routedNames,
  ];
  for (const names of selections) {
    const prompt = buildSkillInstructionsPrompt(entries(names), "load_skill");
    for (const name of routedNames) {
      assert.equal(
        mentions(prompt, name),
        names.includes(name),
        `${names}: ${name}`
      );
    }
    assert(!prompt.includes("workbuddy-"));
  }
});

test("explicit-only skills do not introduce automatic task routes", () => {
  for (const loader of ["load_skill", "read"] as const) {
    assert.equal(
      buildSkillInstructionsPrompt(entries(routedNames, true), loader),
      buildSkillInstructionsPrompt([], loader)
    );
  }
  const domain = entries(["brand-design"]);
  assert.equal(
    buildSkillInstructionsPrompt(
      [...domain, ...entries(["image-generation-core"], true)],
      "read"
    ),
    buildSkillInstructionsPrompt(domain, "read")
  );
});

test("shared creative core is advertised only with an available domain", () => {
  assert.equal(
    buildSkillInstructionsPrompt(entries(["image-generation-core"]), "read"),
    buildSkillInstructionsPrompt([], "read")
  );
});
