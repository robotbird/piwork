// biome-ignore-all lint/performance/noAwaitInLoops: the sync and its assertions are sequential by nature
import "../../support/db-env";
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import { LocalizedError } from "@/lib/i18n/messages";
import {
  createSearchSchema,
  searchDatabaseConfigured,
} from "../../support/search-db-schema";

test("built-in skills are recorded, adopted, protected and healed by the sync", {
  skip: !searchDatabaseConfigured,
}, async () => {
  const { db, drop } = await createSearchSchema();
  const home = process.cwd();
  // The bundle root and `.pi/skills` follow the working directory.
  const sandbox = await mkdtemp(join(tmpdir(), "piwork-system-skills-db-"));
  try {
    await cp(
      resolve(home, "system-skills"),
      resolve(sandbox, "system-skills"),
      { recursive: true }
    );
    process.chdir(sandbox);
    // What an earlier deployment left behind: an uploaded build under the
    // old ID, disabled by its administrator.
    const legacy = join(".pi", "skills", "pdf");
    await mkdir(legacy, { recursive: true });
    await writeFile(
      join(legacy, "SKILL.md"),
      "---\nname: pdf\ndescription: Legacy build\nversion: 1.0.0\n---\n\nlegacy\n"
    );
    await db.execute(
      sql`INSERT INTO "Skill"(name,description,"displayName",enabled,"relativePath",source,version) VALUES ('pdf','Legacy build','Pdf',false,'.pi/skills/pdf/SKILL.md','upload','1.0.0')`
    );

    const managed = await import("@/lib/ai/managed-skills");
    const { systemSkills } = await import("@/lib/ai/system-skill-catalog");
    const names = systemSkills.map((definition) => definition.name);

    assert.equal(await managed.syncSystemSkills(), true);
    const rows = await db.execute(
      sql`SELECT name, source, enabled, version, "relativePath", "sourcePackage" FROM "Skill" ORDER BY name`
    );
    assert.deepEqual(
      rows.map((row) => row.name),
      [...names].sort()
    );
    for (const row of rows) {
      assert.equal(row.source, "system", String(row.name));
      assert.equal(row.relativePath, `.pi/skills/${row.name}/SKILL.md`);
      assert.equal(row.sourcePackage, null);
      assert.match(String(row.version), /^\d+\.\d+\.\d+$/);
    }
    // The renamed predecessor hands over its record and its enabled choice.
    const reading = rows.find((row) => row.name === "pdf-reading");
    assert.equal(reading?.enabled, false);
    assert.deepEqual((await readdir(".pi/skills")).sort(), [...names].sort());
    const [batch] = await readdir(".pi/skills-replaced");
    assert.equal(
      await readFile(
        join(".pi", "skills-replaced", batch, "pdf", "SKILL.md"),
        "utf8"
      ),
      "---\nname: pdf\ndescription: Legacy build\nversion: 1.0.0\n---\n\nlegacy\n"
    );

    const { skills, diagnostics } =
      await managed.loadManagedProjectSkillSummaries();
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      skills.map((skill) => skill.name).sort(),
      [...names].sort()
    );
    assert(skills.every((skill) => skill.source === "system"));

    // Nothing left to do.
    assert.equal(await managed.syncSystemSkills(), false);

    // A system skill is owned by the release.
    await assert.rejects(
      managed.deleteManagedProjectSkill("pdf-reading"),
      (error: unknown) =>
        error instanceof LocalizedError &&
        error.messageKey === "api.skillSystemProtected"
    );

    // A folder removed by hand is put back before the next chat.
    await rm(join(".pi", "skills", "office-documents"), { recursive: true });
    const enabled = await managed.loadEnabledManagedProjectSkills();
    assert(enabled.skills.some((skill) => skill.name === "office-documents"));
    assert.deepEqual((await readdir(".pi/skills")).sort(), [...names].sort());

    // Deleting a skill that came from a Pi package updates the package's
    // list and leaves the package itself installed.
    const pkgSkill = join(".pi", "skills", "packaged");
    await mkdir(pkgSkill, { recursive: true });
    await writeFile(
      join(pkgSkill, "SKILL.md"),
      "---\nname: packaged\ndescription: From a package\n---\n"
    );
    await db.execute(
      sql`INSERT INTO "Skill"(name,description,"displayName","relativePath",source,"sourcePackage") VALUES ('packaged','From a package','Packaged','.pi/skills/packaged/SKILL.md','pi-package','npm:fixture-package@1.0.0')`
    );
    await db.execute(
      sql`INSERT INTO "PiPackage"(source,name,"resourceSummary","installedSkills") VALUES ('npm:fixture-package@1.0.0','fixture-package','{"extensions":1,"prompts":0,"skills":0,"themes":0}'::json,'["packaged"]'::json)`
    );
    await managed.deleteManagedProjectSkill("packaged");
    await assert.rejects(readdir(pkgSkill), { code: "ENOENT" });
    assert.deepEqual(
      (
        await db.execute(
          sql`SELECT "installedSkills" FROM "PiPackage" WHERE source='npm:fixture-package@1.0.0'`
        )
      )[0]?.installedSkills,
      []
    );
  } finally {
    process.chdir(home);
    await drop();
    await rm(sandbox, { force: true, recursive: true });
  }
});
