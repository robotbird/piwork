import assert from "node:assert/strict";
import test from "node:test";
import {
  getCatalogSkillIcon,
  publicSkillCatalog,
} from "../../../lib/ai/skill-catalog.ts";
import {
  catalogIconKeys,
  systemSkillCatalog,
} from "../../../lib/ai/system-skill-catalog.ts";

test("every catalog skill uses a known icon key", () => {
  const known = new Set<string>(catalogIconKeys);
  for (const skill of [...publicSkillCatalog, ...systemSkillCatalog]) {
    assert.ok(
      known.has(skill.icon),
      `${skill.name} uses unknown icon key "${skill.icon}"`
    );
  }
});

test("catalog skills have their own icon instead of the fallback", () => {
  for (const skill of publicSkillCatalog) {
    assert.notEqual(skill.icon, "sparkles", skill.name);
  }
});

test("catalog skills do not share icon keys", () => {
  const icons = publicSkillCatalog.map((skill) => skill.icon);
  assert.equal(new Set(icons).size, icons.length);
});

test("bundled skills do not share icon keys", () => {
  const icons = systemSkillCatalog.map((skill) => skill.icon);
  assert.equal(new Set(icons).size, icons.length);
});

test("getCatalogSkillIcon resolves catalog skills and falls back to sparkles", () => {
  const [sample] = publicSkillCatalog;
  assert.ok(sample);
  assert.equal(getCatalogSkillIcon(sample.name), sample.icon);
  assert.equal(getCatalogSkillIcon("not-a-catalog-skill"), "sparkles");
});

test("getCatalogSkillIcon resolves every bundled skill to its own icon", () => {
  for (const skill of systemSkillCatalog) {
    assert.equal(getCatalogSkillIcon(skill.name), skill.icon, skill.name);
  }
});
