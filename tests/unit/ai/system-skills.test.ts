// biome-ignore-all lint/performance/noAwaitInLoops: fixtures and assertions run in order on purpose
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import en from "../../../i18n/messages/en.json";
import zh from "../../../i18n/messages/zh.json";
import { formatSkillDisplayName } from "../../../lib/ai/skill-display";
import { validateSkillName } from "../../../lib/ai/skills";
import {
  type SystemSkillDefinition,
  systemSkillCatalog,
  systemSkillMessagePrefix,
  systemSkills,
} from "../../../lib/ai/system-skill-catalog";
import {
  materializeSystemSkills,
  SYSTEM_SKILLS_ROOT,
  type SystemSkillRecordState,
} from "../../../lib/ai/system-skills";

/** `<domain>-<role>` with two or three segments, at most 32 characters. */
const SYSTEM_SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+){1,2}$/;
const MAX_SYSTEM_SKILL_NAME_LENGTH = 32;
const MAX_DESCRIPTION_LENGTH = 1024;

function flatten(value: object, prefix = ""): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [key, message] of Object.entries(value)) {
    if (typeof message === "string") {
      entries[`${prefix}${key}`] = message;
    } else {
      Object.assign(entries, flatten(message, `${prefix}${key}.`));
    }
  }
  return entries;
}

async function listSkillFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.name.endsWith(".md")) {
        files.push(path);
      }
    }
  };
  await walk(directory);
  return files;
}

test("bundled skills follow the naming rules and match the manifest", async () => {
  const directories = (
    await readdir(SYSTEM_SKILLS_ROOT, { withFileTypes: true })
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.deepEqual(
    [...directories].sort(),
    systemSkills.map((definition) => definition.name).sort()
  );
  assert.equal(new Set(directories).size, directories.length);

  const names = new Set(systemSkills.map((definition) => definition.name));
  for (const definition of systemSkills) {
    const { name } = definition;
    assert.match(name, SYSTEM_SKILL_NAME_PATTERN, name);
    assert(name.length <= MAX_SYSTEM_SKILL_NAME_LENGTH, name);
    assert(!name.startsWith("piwork-"), name);
    assert.doesNotThrow(() => validateSkillName(name), name);
    for (const alias of definition.replaces ?? []) {
      assert(!names.has(alias), `${alias} is still a system skill`);
    }

    const text = await readFile(
      join(SYSTEM_SKILLS_ROOT, name, "SKILL.md"),
      "utf8"
    );
    const { frontmatter } = parseFrontmatter(text);
    assert.equal(frontmatter.name, name);
    assert.match(String(frontmatter.version), /^\d+\.\d+\.\d+$/, name);
    assert(frontmatter.license, `${name} declares no license`);

    // The description routes the model: general, bilingual and within the
    // limit Pi enforces.
    const description = String(frontmatter.description);
    assert(description.length <= MAX_DESCRIPTION_LENGTH, name);
    assert.match(description, /[A-Za-z]{3,}/, `${name} is not in English`);
    assert.match(description, /[\u4e00-\u9fff]/, `${name} is not in Chinese`);
    assert(
      description === description.trim() && !/\s{2,}/.test(description),
      `${name} has stray whitespace`
    );
  }
});

test("a skill that ships Python scripts declares what they need", async () => {
  const dockerfile = await readFile(
    join(process.cwd(), "docker", "pi-runtime", "Dockerfile"),
    "utf8"
  );
  assert(
    dockerfile.includes("system-skills/*/requirements.txt"),
    "the sandbox image installs what the skills declare"
  );
  for (const definition of systemSkills) {
    const directory = join(SYSTEM_SKILLS_ROOT, definition.name);
    const files = await readdir(directory);
    const scripts = await readdir(join(directory, "scripts")).catch(
      () => [] as string[]
    );
    const hasPython = scripts.some((name) => name.endsWith(".py"));
    assert.equal(
      files.includes("requirements.txt"),
      hasPython,
      `${definition.name}: requirements.txt ${hasPython ? "is missing" : "is not needed"}`
    );
    if (!hasPython) {
      continue;
    }
    const { frontmatter } = parseFrontmatter(
      await readFile(join(directory, "SKILL.md"), "utf8")
    );
    const compatibility = String(frontmatter.compatibility ?? "").toLowerCase();
    const requirements = (
      await readFile(join(directory, "requirements.txt"), "utf8")
    )
      .split("\n")
      .filter((line) => line.trim() && !line.startsWith("#"));
    for (const line of requirements) {
      // A pinned or bounded pip requirement, so the image build stays reproducible.
      assert.match(
        line,
        /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[^\]]+\])?\s*(==|>=|~=|<=|>|<|!=)\s*[0-9][A-Za-z0-9.*+!-]*$/,
        `${definition.name}: ${line}`
      );
      const name = line.match(/^[A-Za-z0-9][A-Za-z0-9._-]*/)?.[0];
      assert(
        name && compatibility.includes(name.replaceAll("_", "-").toLowerCase()),
        `${definition.name}: compatibility does not name ${name}`
      );
    }
  }
});

test("bundled skills reference each other by current ID only", async () => {
  const legacy = new Set(
    systemSkills.flatMap((definition) => [...(definition.replaces ?? [])])
  );
  const current = new Set(systemSkills.map((definition) => definition.name));
  for (const definition of systemSkills) {
    for (const file of await listSkillFiles(
      join(SYSTEM_SKILLS_ROOT, definition.name)
    )) {
      const text = await readFile(file, "utf8");
      assert(!text.includes("piwork-"), file);
      for (const [reference] of text.matchAll(
        /`([a-z0-9]+(?:-[a-z0-9]+)+)`/g
      )) {
        assert(
          !legacy.has(reference),
          `${file} still references the replaced ID "${reference}"`
        );
      }
    }
  }
  // The router dispatches by ID: every specialist it names exists.
  const routing = await readFile(
    join(SYSTEM_SKILLS_ROOT, "office-routing", "SKILL.md"),
    "utf8"
  );
  for (const name of current) {
    if (name !== "office-routing" && name !== "skill-creator") {
      assert(routing.includes(`\`${name}\``), `office-routing lacks ${name}`);
    }
  }
});

test("the display catalog covers every bundled skill in both locales", () => {
  const catalogs = { en: flatten(en), zh: flatten(zh) };
  assert.deepEqual(
    systemSkillCatalog.map((skill) => skill.name),
    systemSkills.map((definition) => definition.name)
  );
  for (const skill of systemSkillCatalog) {
    const prefix = systemSkillMessagePrefix(skill.name);
    assert(prefix, skill.name);
    assert.equal(skill.displayName, `${prefix}.displayName`);
    assert.equal(skill.description, `${prefix}.description`);
    assert.deepEqual(
      skill.capabilities,
      [1, 2, 3].map((index) => `${prefix}.capability${index}`)
    );
    assert.equal(skill.source, "skills.sourceSystem");
    assert.equal(skill.sourceType, "official");
    for (const key of [
      ...skill.capabilities,
      skill.description,
      skill.displayName,
      skill.source,
      "skills.systemSkillNote",
      "api.skillSystemProtected",
    ]) {
      for (const locale of ["en", "zh"] as const) {
        assert(catalogs[locale][key], `${locale} lacks ${key}`);
      }
    }
  }
  assert.equal(formatSkillDisplayName("pdf-reading"), "PDF Reading");
});

async function writeBundledSkill(
  directory: string,
  version: string,
  body: string,
  extra: Record<string, string> = {}
) {
  await mkdir(join(directory, "scripts"), { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${directory.split("/").at(-1)}\ndescription: >-\n  Fixture skill ${version}.\n  测试技能 ${version}。\nversion: ${version}\nlicense: Apache-2.0\n---\n\n# Fixture\n\n${body}\n`
  );
  await writeFile(join(directory, "scripts", "tool.txt"), version);
  for (const [path, content] of Object.entries(extra)) {
    await writeFile(join(directory, path), content);
  }
}

const definitions: readonly SystemSkillDefinition[] = [
  { name: "alpha" },
  { name: "beta", replaces: ["old-beta"] },
];

function record(
  name: string,
  overrides: Partial<SystemSkillRecordState> = {}
): SystemSkillRecordState {
  return {
    enabled: true,
    name,
    source: "system",
    uploadedBy: null,
    ...overrides,
  };
}

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "piwork-system-skills-"));
  const cwd = join(home, "work");
  const root = join(home, "repo", "system-skills");
  await mkdir(cwd, { recursive: true });
  await writeBundledSkill(join(root, "alpha"), "1.0.0", "Alpha");
  await writeBundledSkill(join(root, "beta"), "2.0.0", "Beta");
  const warnings: string[] = [];
  const sync = (records: readonly SystemSkillRecordState[]) =>
    materializeSystemSkills({
      cwd,
      definitions,
      records,
      root,
      warn: (message) => warnings.push(message),
    });
  return {
    cleanup: () => rm(home, { force: true, recursive: true }),
    cwd,
    root,
    sync,
    warnings,
  };
}

test("a fresh deployment receives every bundled skill as an enabled system skill", async () => {
  const f = await fixture();
  try {
    const { changes, skipped } = await f.sync([]);
    assert.deepEqual(skipped, []);
    assert.deepEqual(changes, [
      {
        reason: "installed",
        summary: {
          description: "Fixture skill 1.0.0. 测试技能 1.0.0。",
          displayName: "Alpha",
          enabled: true,
          name: "alpha",
          source: "system",
          version: "1.0.0",
        },
        type: "upsert",
        uploadedBy: null,
      },
      {
        reason: "installed",
        summary: {
          description: "Fixture skill 2.0.0. 测试技能 2.0.0。",
          displayName: "Beta",
          enabled: true,
          name: "beta",
          source: "system",
          version: "2.0.0",
        },
        type: "upsert",
        uploadedBy: null,
      },
    ]);
    const installed = join(f.cwd, ".pi", "skills");
    assert.deepEqual((await readdir(installed)).sort(), ["alpha", "beta"]);
    assert.equal(
      await readFile(join(installed, "alpha", "scripts", "tool.txt"), "utf8"),
      "1.0.0"
    );

    // An unchanged deployment is left alone.
    assert.deepEqual(await f.sync([record("alpha"), record("beta")]), {
      changes: [],
      skipped: [],
    });
  } finally {
    await f.cleanup();
  }
});

test("a new release replaces a system skill and keeps the enabled choice", async () => {
  const f = await fixture();
  try {
    await f.sync([]);
    await writeBundledSkill(join(f.root, "alpha"), "1.1.0", "Alpha, revised");
    const { changes } = await f.sync([
      record("alpha", { enabled: false }),
      record("beta"),
    ]);
    assert.equal(changes.length, 1);
    assert.equal(changes[0]?.type, "upsert");
    if (changes[0]?.type !== "upsert") {
      return;
    }
    assert.equal(changes[0].reason, "updated");
    assert.equal(changes[0].summary.version, "1.1.0");
    assert.equal(changes[0].summary.enabled, false);
    assert.match(
      await readFile(join(f.cwd, ".pi", "skills", "alpha", "SKILL.md"), "utf8"),
      /revised/
    );
    // A system skill replaced by its own new release has nothing to keep.
    await assert.rejects(readdir(join(f.cwd, ".pi", "skills-replaced")), {
      code: "ENOENT",
    });
  } finally {
    await f.cleanup();
  }
});

test("an uploaded copy with the same name is adopted and kept as a backup", async () => {
  const f = await fixture();
  try {
    const uploaded = join(f.cwd, ".pi", "skills", "alpha");
    await mkdir(uploaded, { recursive: true });
    await writeFile(
      join(uploaded, "SKILL.md"),
      "---\nname: alpha\ndescription: Custom\n---\n\ncustom"
    );
    const { changes } = await f.sync([
      record("alpha", { enabled: false, source: "upload", uploadedBy: "u1" }),
    ]);
    const adopted = changes.find(
      (change) => change.type === "upsert" && change.summary.name === "alpha"
    );
    if (adopted?.type !== "upsert") {
      return assert.fail("expected an upsert for alpha");
    }
    assert.equal(adopted.reason, "adopted");
    assert.equal(adopted.summary.enabled, false);
    assert.equal(adopted.uploadedBy, "u1");
    assert.doesNotMatch(
      await readFile(join(uploaded, "SKILL.md"), "utf8"),
      /custom/
    );
    const [batch] = await readdir(join(f.cwd, ".pi", "skills-replaced"));
    assert.match(String(batch), /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(
      await readFile(
        join(
          f.cwd,
          ".pi",
          "skills-replaced",
          String(batch),
          "alpha",
          "SKILL.md"
        ),
        "utf8"
      ),
      "---\nname: alpha\ndescription: Custom\n---\n\ncustom"
    );
  } finally {
    await f.cleanup();
  }
});

test("an identical copy only changes hands: no rewrite, no backup", async () => {
  const f = await fixture();
  try {
    await f.sync([]);
    const { changes } = await f.sync([
      record("alpha", { enabled: false, source: "upload", uploadedBy: "u1" }),
      record("beta"),
    ]);
    assert.deepEqual(changes, [
      {
        reason: "adopted",
        summary: {
          description: "Fixture skill 1.0.0. 测试技能 1.0.0。",
          displayName: "Alpha",
          enabled: false,
          name: "alpha",
          source: "system",
          version: "1.0.0",
        },
        type: "upsert",
        uploadedBy: "u1",
      },
    ]);
    await assert.rejects(readdir(join(f.cwd, ".pi", "skills-replaced")), {
      code: "ENOENT",
    });
  } finally {
    await f.cleanup();
  }
});

test("a renamed predecessor is retired and hands over its enabled choice", async () => {
  const f = await fixture();
  try {
    const skills = join(f.cwd, ".pi", "skills");
    const old = join(skills, "old-beta");
    const adopted = join(skills, "alpha");
    await mkdir(old, { recursive: true });
    await mkdir(adopted, { recursive: true });
    await writeFile(
      join(old, "SKILL.md"),
      "---\nname: old-beta\ndescription: x\n---\n"
    );
    await writeFile(
      join(adopted, "SKILL.md"),
      "---\nname: alpha\ndescription: y\n---\n"
    );
    const { changes } = await f.sync([
      record("alpha", { source: "upload" }),
      record("old-beta", { enabled: false, source: "upload" }),
    ]);
    assert.deepEqual(
      changes.map((change) =>
        change.type === "retire" ? change.type : change.reason
      ),
      ["adopted", "retire", "installed"]
    );
    assert.deepEqual(changes[1], { name: "old-beta", type: "retire" });
    assert.deepEqual((await readdir(skills)).sort(), ["alpha", "beta"]);
    const upsert = changes.find(
      (change) => change.type === "upsert" && change.summary.name === "beta"
    );
    if (upsert?.type !== "upsert") {
      return assert.fail("expected an upsert for beta");
    }
    assert.equal(upsert.summary.enabled, false);
    // Everything this run replaced is kept together in one batch.
    const batches = await readdir(join(f.cwd, ".pi", "skills-replaced"));
    assert.equal(batches.length, 1);
    assert.deepEqual(
      (
        await readdir(join(f.cwd, ".pi", "skills-replaced", batches[0] ?? ""))
      ).sort(),
      ["alpha", "old-beta"]
    );
  } finally {
    await f.cleanup();
  }
});

test("a skill owned by a Pi package is never touched", async () => {
  const f = await fixture();
  try {
    const packaged = join(f.cwd, ".pi", "skills", "alpha");
    await mkdir(packaged, { recursive: true });
    await writeFile(join(packaged, "SKILL.md"), "packaged");
    const { changes, skipped } = await f.sync([
      record("alpha", { source: "pi-package" }),
    ]);
    assert.deepEqual(skipped, [{ name: "alpha", reason: "owned-by-package" }]);
    assert.equal(changes.length, 1);
    assert.equal(
      await readFile(join(packaged, "SKILL.md"), "utf8"),
      "packaged"
    );
    assert.equal(f.warnings.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("stale staging folders are removed and unsafe bundles are skipped", async () => {
  const f = await fixture();
  try {
    const skills = join(f.cwd, ".pi", "skills");
    await mkdir(join(skills, ".system-skill-stale"), { recursive: true });
    await symlink("/etc/passwd", join(f.root, "alpha", "link.txt"));

    const { changes, skipped } = await f.sync([]);
    assert.deepEqual(skipped, [{ name: "alpha", reason: "invalid-bundle" }]);
    assert.equal(changes.length, 1);
    await assert.rejects(readdir(join(skills, ".system-skill-stale")), {
      code: "ENOENT",
    });
    await assert.rejects(readdir(join(skills, "alpha")), { code: "ENOENT" });
    assert.equal(f.warnings.length, 1);
    assert.match(
      f.warnings[0] ?? "",
      /^System skill "alpha" is missing or invalid; skipped\.$/
    );
  } finally {
    await f.cleanup();
  }
});
