import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  mkdir,
  open,
  opendir,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import type { SkillRecord } from "@/lib/db/schema";
import { skillBundleManifestSchema } from "@/lib/runtime/protocol/skill-bundle";
import { formatSkillDisplayName, parseSkillVersion } from "./skill-display";
import { forEachSkillFile } from "./skill-file-operations";
import { SKILL_LIMITS } from "./skill-limits";
import type { ProjectSkillSummary } from "./skills";
import {
  type SystemSkillDefinition,
  systemSkills,
} from "./system-skill-catalog";

/** Root of the skills that ship with piwork. Nothing is copied at build time. */
export const SYSTEM_SKILLS_ROOT = resolve(process.cwd(), "system-skills");

/**
 * Copies a sync replaces are kept here, under `.pi`, for manual recovery.
 * They are administrator data and are never deleted automatically.
 */
const REPLACED_DIRECTORY = "skills-replaced";
/** Staging folders are dot-prefixed, so Pi's loader never discovers them. */
const STAGING_PREFIX = ".system-skill-";

export type SystemSkillRecordState = Pick<
  SkillRecord,
  "enabled" | "name" | "source" | "uploadedBy"
>;

export type SystemSkillChange =
  | {
      type: "upsert";
      /** `installed`: new in this release; `updated`: new content of a system skill; `adopted`: replaced a copy that was not a system skill. */
      reason: "adopted" | "installed" | "updated";
      summary: ProjectSkillSummary;
      uploadedBy: string | null;
    }
  | { type: "retire"; name: string };

export type SystemSkillSyncResult = {
  changes: SystemSkillChange[];
  skipped: Array<{ name: string; reason: string }>;
};

type SkillFile = { bytes: Buffer; path: string; sha256: string };

const skillPathRule = skillBundleManifestSchema.shape.files.element.shape.path;

async function pathExists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Regular files of a skill directory, dot-files excluded, each with its
 * content hash. Symbolic links and special files are refused, and every path
 * must satisfy the sandbox bundle rule, so a synced skill always snapshots.
 */
async function readSkillTree(root: string): Promise<SkillFile[]> {
  const files: SkillFile[] = [];
  let totalBytes = 0;
  const walk = async (directory: string, prefix: string): Promise<void> => {
    for await (const entry of await opendir(directory)) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (files.length >= SKILL_LIMITS.files) {
        throw new Error("system-skills:file-limit");
      }
      if (!skillPathRule.safeParse(path).success) {
        throw new Error(`system-skills:unsafe-path:${path}`);
      }
      const handle = await open(
        join(directory, entry.name),
        constants.O_RDONLY |
          constants.O_NOFOLLOW |
          constants.O_NONBLOCK |
          (entry.isDirectory() ? constants.O_DIRECTORY : 0)
      );
      try {
        const info = await handle.stat();
        if (info.isDirectory()) {
          await walk(join(directory, entry.name), path);
          continue;
        }
        if (!info.isFile()) {
          throw new Error(`system-skills:unsupported-file:${path}`);
        }
        totalBytes += info.size;
        if (
          info.size > SKILL_LIMITS.fileBytes ||
          totalBytes > SKILL_LIMITS.totalBytes
        ) {
          throw new Error("system-skills:size-limit");
        }
        const bytes = await handle.readFile();
        files.push({
          bytes,
          path,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
      } finally {
        await handle.close();
      }
    }
  };
  await walk(root, "");
  return files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  );
}

function sameFiles(left: readonly SkillFile[], right: readonly SkillFile[]) {
  return (
    left.length === right.length &&
    left.every((file, index) => {
      const other = right[index];
      return other?.path === file.path && other.sha256 === file.sha256;
    })
  );
}

/** The bundled skill as Pi loads it, or null when the directory is not a valid skill. */
async function readBundledSkill(directory: string, name: string) {
  const loaded = loadSkillsFromDir({ dir: directory, source: "piwork" });
  const skill = loaded.skills.find((candidate) => candidate.name === name);
  if (!skill || loaded.skills.length !== 1 || loaded.diagnostics.length) {
    return null;
  }
  const files = await readSkillTree(directory).catch(() => null);
  const manifest = files?.find((file) => file.path === "SKILL.md");
  if (!files || !manifest) {
    return null;
  }
  const summary: ProjectSkillSummary = {
    description: skill.description,
    displayName: formatSkillDisplayName(name),
    enabled: true,
    name,
    source: "system",
    version: parseSkillVersion(manifest.bytes.toString("utf8")) ?? "",
  };
  return { files, summary };
}

async function removeStaleStaging(skillsDirectory: string) {
  let entries: string[];
  try {
    entries = await readdir(skillsDirectory);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith(STAGING_PREFIX)) {
      // biome-ignore lint/performance/noAwaitInLoops: a handful of leftovers, removed one by one
      await rm(join(skillsDirectory, entry), {
        force: true,
        recursive: true,
      });
    }
  }
}

/** Write a skill through a staging folder and swap it in with one rename. */
async function writeSkill(
  skillsDirectory: string,
  name: string,
  files: readonly SkillFile[]
) {
  const staging = join(skillsDirectory, `${STAGING_PREFIX}${randomUUID()}`);
  await mkdir(staging, { recursive: true });
  try {
    await forEachSkillFile(
      files,
      SKILL_LIMITS.hostWriteConcurrency,
      async (file) => {
        const target = join(staging, file.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.bytes);
      }
    );
    await rename(staging, join(skillsDirectory, name));
  } catch (error) {
    await rm(staging, { force: true, recursive: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Brings `.pi/skills` in line with the bundled skills and reports what the
 * caller has to record. A system skill owns its name: an uploaded copy with
 * the same name, or with an ID the skill replaces, gives way to it. A copy
 * that differs from the release is moved aside first and kept. A skill that
 * belongs to an installed Pi package is left untouched.
 *
 * Only the filesystem changes here; records are the caller's responsibility,
 * so the rules can be exercised without a database.
 */
export async function materializeSystemSkills({
  cwd = process.cwd(),
  root = SYSTEM_SKILLS_ROOT,
  definitions = systemSkills,
  records,
  warn = (message) => console.warn(message),
}: {
  cwd?: string;
  root?: string;
  /** The bundled skills to sync; tests pass a fixture manifest. */
  definitions?: readonly SystemSkillDefinition[];
  records: readonly SystemSkillRecordState[];
  warn?: (message: string) => void;
}): Promise<SystemSkillSyncResult> {
  const skillsDirectory = join(cwd, ".pi", "skills");
  const recordsByName = new Map(
    records.map((record) => [record.name, record] as const)
  );
  const changes: SystemSkillChange[] = [];
  const skipped: SystemSkillSyncResult["skipped"] = [];
  // Every folder this run replaces goes to one batch, kept for recovery.
  let replacedBatch: string | null = null;
  const moveAside = async (directory: string) => {
    replacedBatch ??= join(
      cwd,
      ".pi",
      REPLACED_DIRECTORY,
      `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`
    );
    await mkdir(replacedBatch, { recursive: true });
    await rename(directory, join(replacedBatch, basename(directory)));
  };

  await removeStaleStaging(skillsDirectory);

  for (const definition of definitions) {
    const { name } = definition;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: skills are synced one at a time so a failure stays local
      const bundled = await readBundledSkill(join(root, name), name);
      if (!bundled) {
        skipped.push({ name, reason: "invalid-bundle" });
        warn(`System skill "${name}" is missing or invalid; skipped.`);
        continue;
      }
      const existing = recordsByName.get(name);
      if (existing?.source === "pi-package") {
        skipped.push({ name, reason: "owned-by-package" });
        warn(
          `System skill "${name}" collides with a Pi package skill; skipped.`
        );
        continue;
      }

      const target = join(skillsDirectory, name);
      const installed = await readSkillTree(target).catch(() => null);
      const identical = installed ? sameFiles(installed, bundled.files) : false;
      if (identical && existing?.source === "system") {
        continue;
      }

      // Retire renamed predecessors. The administrator's enabled choice and
      // uploader of the closest earlier record carry over to the new skill.
      const predecessors = [
        existing,
        ...(definition.replaces ?? []).map(
          (alias) => recordsByName.get(alias) ?? undefined
        ),
      ].filter((record): record is SystemSkillRecordState => Boolean(record));
      for (const alias of definition.replaces ?? []) {
        const aliasRecord = recordsByName.get(alias);
        if (aliasRecord?.source === "pi-package") {
          continue;
        }
        const aliasDirectory = join(skillsDirectory, alias);
        // biome-ignore lint/performance/noAwaitInLoops: a few predecessors, checked one at a time
        if (await pathExists(aliasDirectory)) {
          await moveAside(aliasDirectory);
        }
        if (aliasRecord) {
          changes.push({ name: alias, type: "retire" });
          recordsByName.delete(alias);
        }
      }

      // The previous release of a system skill is reproducible from the
      // repository; any other copy is kept for recovery. Identical files stay
      // in place, so only the record changes hands.
      if (identical) {
        // Nothing to write or to keep.
      } else if (installed && existing?.source === "system") {
        await rm(target, { recursive: true });
      } else if (await pathExists(target)) {
        await moveAside(target);
      }
      if (!identical) {
        await writeSkill(skillsDirectory, name, bundled.files);
      }
      changes.push({
        reason: installed
          ? existing?.source === "system"
            ? "updated"
            : "adopted"
          : "installed",
        summary: {
          ...bundled.summary,
          enabled: predecessors[0]?.enabled ?? true,
        },
        type: "upsert",
        uploadedBy:
          predecessors.find((record) => record.uploadedBy)?.uploadedBy ?? null,
      });
    } catch (error) {
      skipped.push({ name, reason: "error" });
      warn(
        `System skill "${name}" could not be synced: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  return { changes, skipped };
}
