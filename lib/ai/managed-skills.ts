import type { Skill } from "@earendil-works/pi-coding-agent";
import {
  getPiPackageBySource,
  updatePiPackage,
} from "@/lib/db/pi-package-queries";
import {
  deleteSkillRecord,
  getSkillRecords,
  setSkillRecordEnabled,
  upsertSkillRecord,
} from "@/lib/db/queries";
import type { SkillRecord } from "@/lib/db/schema";
import { LocalizedError } from "@/lib/i18n/messages";
import {
  deleteProjectSkill,
  loadAllProjectSkills,
  loadProjectSkillSummaries,
  type ProjectSkillSummary,
  validateSkillName,
} from "./skills";
import { systemSkills } from "./system-skill-catalog";
import { materializeSystemSkills } from "./system-skills";

function projectSkillRelativePath(name: string) {
  return `.pi/skills/${name}/SKILL.md`;
}

let systemSkillsSync: Promise<boolean> | null = null;
/** Set once a sync has compared the folder with the release in this process. */
let systemSkillsVerified = false;
let systemSkillsFailedAt = 0;
/** Skills the last sync left alone, such as a name owned by a Pi package. */
let systemSkillsUnresolved = new Set<string>();
/** A failed sync is not retried on every chat request. */
const SYSTEM_SKILLS_RETRY_INTERVAL_MS = 60_000;

/** Built-in skills that are missing from the folder or not recorded as system skills. */
function systemSkillsOutOfPlace(
  records: readonly SkillRecord[],
  diskSkills: readonly ProjectSkillSummary[]
): Set<string> {
  const recordsByName = new Map(
    records.map((record) => [record.name, record] as const)
  );
  const onDisk = new Set(diskSkills.map((skill) => skill.name));
  return new Set(
    systemSkills
      .filter(
        (definition) =>
          !onDisk.has(definition.name) ||
          recordsByName.get(definition.name)?.source !== "system"
      )
      .map((definition) => definition.name)
  );
}

function ensureSystemSkills(
  records: readonly SkillRecord[],
  diskSkills: readonly ProjectSkillSummary[]
): Promise<boolean> {
  const outOfPlace = systemSkillsOutOfPlace(records, diskSkills);
  if (systemSkillsVerified && !outOfPlace.size) {
    return Promise.resolve(false);
  }
  if (
    Date.now() - systemSkillsFailedAt < SYSTEM_SKILLS_RETRY_INTERVAL_MS ||
    (systemSkillsVerified &&
      [...outOfPlace].every((name) => systemSkillsUnresolved.has(name)))
  ) {
    return Promise.resolve(false);
  }
  return syncSystemSkills().catch((error) => {
    console.error("Failed to sync the built-in skills:", error);
    return false;
  });
}

async function applySystemSkillChanges(): Promise<boolean> {
  const records = await getSkillRecords();
  const { changes, skipped } = await materializeSystemSkills({ records });
  // Records follow the file moves in order, one skill at a time.
  for (const change of changes) {
    const write =
      change.type === "upsert"
        ? upsertSkillRecord({
            ...change.summary,
            relativePath: projectSkillRelativePath(change.summary.name),
            sourcePackage: null,
            uploadedBy: change.uploadedBy,
          })
        : deleteSkillRecord(change.name);
    // biome-ignore lint/performance/noAwaitInLoops: each record is written after the previous one settled
    await write;
  }
  if (changes.length) {
    console.info(`Synced ${changes.length} built-in skill change(s).`);
  }
  systemSkillsVerified = true;
  systemSkillsFailedAt = 0;
  systemSkillsUnresolved = new Set(skipped.map(({ name }) => name));
  return changes.length > 0;
}

/**
 * Materializes the skills that ship with piwork into `.pi/skills` and records
 * them. Resolves to true when something changed. Single-flight per process;
 * runs at server start, when the admin skills page loads, and before the
 * first chat that finds a built-in skill missing.
 */
export function syncSystemSkills(): Promise<boolean> {
  systemSkillsSync ??= applySystemSkillChanges()
    .catch((error: unknown) => {
      systemSkillsFailedAt = Date.now();
      throw error;
    })
    .finally(() => {
      systemSkillsSync = null;
    });
  return systemSkillsSync;
}

async function reconcileProjectSkills(cwd = process.cwd()) {
  // Built-in skills are installed by the sync rather than discovered; when
  // one is missing, run it once and read the folder again.
  for (let pass = 0; pass < 2; pass += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: the second pass re-reads the folder after the sync
    const [{ diagnostics, skills }, records] = await Promise.all([
      loadProjectSkillSummaries(cwd),
      getSkillRecords(),
    ]);
    if (pass === 0 && (await ensureSystemSkills(records, skills))) {
      continue;
    }
    const recordsByName = new Map(
      records.map((record) => [record.name, record] as const)
    );

    await Promise.all(
      skills.flatMap((summary) => {
        const record = recordsByName.get(summary.name);
        const relativePath =
          record?.relativePath ?? projectSkillRelativePath(summary.name);
        // A record owns its source: it is set when the skill is registered
        // (upload, package or system) and cannot be derived from the folder.
        if (
          record &&
          record.description === summary.description &&
          record.displayName === summary.displayName &&
          record.version === summary.version &&
          record.relativePath === relativePath
        ) {
          return [];
        }
        return [
          upsertSkillRecord({
            description: summary.description,
            displayName: summary.displayName,
            enabled: record?.enabled ?? summary.enabled,
            name: summary.name,
            relativePath,
            source: record?.source ?? summary.source,
            uploadedBy: record?.uploadedBy ?? null,
            version: summary.version,
          }),
        ];
      })
    );

    return { diagnostics, diskSkills: skills };
  }
  throw new Error("Built-in skills did not settle after a sync.");
}

export async function loadManagedProjectSkillSummaries({
  cwd = process.cwd(),
  enabledOnly = false,
}: {
  cwd?: string;
  enabledOnly?: boolean;
} = {}) {
  const { diagnostics, diskSkills } = await reconcileProjectSkills(cwd);
  const records = await getSkillRecords({ enabledOnly });
  const diskByName = new Map(diskSkills.map((item) => [item.name, item]));
  const skills: ProjectSkillSummary[] = records.flatMap((record) => {
    const diskSkill = diskByName.get(record.name);
    if (!diskSkill) {
      return [];
    }
    return [
      {
        description: record.description,
        displayName: record.displayName,
        enabled: record.enabled,
        name: record.name,
        source: record.source,
        version: record.version,
      },
    ];
  });

  return { diagnostics, skills };
}

export async function loadEnabledManagedProjectSkills(cwd = process.cwd()) {
  const { diagnostics } = await reconcileProjectSkills(cwd);
  const [{ skills: diskSkills }, records] = await Promise.all([
    loadAllProjectSkills(cwd),
    getSkillRecords({ enabledOnly: true }),
  ]);
  const enabledNames = new Set(records.map((record) => record.name));

  return {
    diagnostics,
    skills: diskSkills.filter((item) => enabledNames.has(item.name)),
  } satisfies { diagnostics: typeof diagnostics; skills: Skill[] };
}

export async function registerManagedProjectSkill({
  name,
  uploadedBy,
  cwd = process.cwd(),
}: {
  name: string;
  uploadedBy: string | null;
  cwd?: string;
}) {
  validateSkillName(name);
  const { skills } = await loadProjectSkillSummaries(cwd);
  const summary = skills.find((item) => item.name === name);
  if (!summary) {
    throw new Error(`Skill "${name}" was not found after installation.`);
  }

  return await upsertSkillRecord({
    description: summary.description,
    displayName: summary.displayName,
    enabled: true,
    name: summary.name,
    relativePath: projectSkillRelativePath(summary.name),
    source: summary.source,
    uploadedBy,
    version: summary.version,
  });
}

/**
 * 注册一个从 pi 包提取的技能。与 registerManagedProjectSkill 的差异:
 * source 固定为 "pi-package" 并落 sourcePackage 列(卸载联动依据),
 * 不使用磁盘推导的 source(那里只有 catalog/upload 二值)。
 */
export async function registerPiPackageSkill({
  name,
  sourcePackage,
  uploadedBy,
  cwd = process.cwd(),
}: {
  name: string;
  sourcePackage: string;
  uploadedBy: string | null;
  cwd?: string;
}) {
  validateSkillName(name);
  const { skills } = await loadProjectSkillSummaries(cwd);
  const summary = skills.find((item) => item.name === name);
  if (!summary) {
    throw new Error(`Skill "${name}" was not found after installation.`);
  }

  return await upsertSkillRecord({
    description: summary.description,
    displayName: summary.displayName,
    enabled: true,
    name: summary.name,
    relativePath: projectSkillRelativePath(summary.name),
    source: "pi-package",
    sourcePackage,
    uploadedBy,
    version: summary.version,
  });
}

export async function setManagedProjectSkillEnabled(
  name: string,
  enabled: boolean
) {
  validateSkillName(name);
  const updated = await setSkillRecordEnabled({ enabled, name });
  if (!updated) {
    throw new Error(`Skill "${name}" was not found.`);
  }
}

export async function deleteManagedProjectSkill(name: string) {
  validateSkillName(name);
  // A system skill is owned by the release that ships it: it is updated in
  // place and may be disabled, but deleting it would only last until the
  // next sync.
  const records = await getSkillRecords();
  const record = records.find((entry) => entry.name === name);
  if (record?.source === "system") {
    throw new LocalizedError("api.skillSystemProtected");
  }
  await deleteProjectSkill(name);
  await deleteSkillRecord(name);
  // A skill extracted from a Pi package leaves the package's list with it;
  // the package itself and its other resources stay installed.
  if (record?.sourcePackage) {
    const pkg = await getPiPackageBySource(record.sourcePackage);
    if (pkg?.installedSkills.includes(name)) {
      await updatePiPackage(record.sourcePackage, {
        installedSkills: pkg.installedSkills.filter((item) => item !== name),
      });
    }
  }
}
