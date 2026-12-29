import assert from "node:assert/strict";
import test from "node:test";
import {
  getCatalogSkillIcon,
  publicSkillCatalog,
  skillIconKeys,
} from "../../../lib/ai/skill-catalog.ts";

test("every catalog skill uses a known icon key", () => {
  const known = new Set<string>(skillIconKeys);
  for (const skill of publicSkillCatalog) {
    assert.ok(
      known.has(skill.icon),
      `${skill.name} uses unknown icon key "${skill.icon}"`
    );
    assert.notEqual(
      skill.icon,
      "sparkles",
      `${skill.name} should have its own icon instead of the fallback`
    );
  }
});

test("catalog skills do not share icon keys", () => {
  const icons = publicSkillCatalog.map((skill) => skill.icon);
  assert.equal(new Set(icons).size, icons.length);
});

test("getCatalogSkillIcon resolves catalog skills and falls back to sparkles", () => {
  const [sample] = publicSkillCatalog;
  assert.ok(sample);
  assert.equal(getCatalogSkillIcon(sample.name), sample.icon);
  assert.equal(getCatalogSkillIcon("not-a-catalog-skill"), "sparkles");
});
