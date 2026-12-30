import type { ProjectSkillSummary } from "./skills";

/**
 * Categories are message keys (`common.*`), so the catalog is safe to read in
 * the browser and in both locales without the legacy label table.
 */
export type SkillCategory =
  | "common.productivity"
  | "common.developerTools"
  | "common.dataAnalysis"
  | "common.contentCreation"
  | "common.efficiency"
  | "common.learning";

/** Filter value that matches every category. */
export const ALL_SKILLS_CATEGORY = "skills.all";

/** Filter chips of the skills page, after "All". */
export const skillCategories: readonly SkillCategory[] = [
  "common.productivity",
  "common.developerTools",
  "common.dataAnalysis",
  "common.contentCreation",
  "common.efficiency",
  "common.learning",
];

/**
 * Icon keys shared by every skill catalog. Each key maps to one hand-drawn
 * SVG tile in `components/skill-icon.tsx`; "sparkles" is the neutral fallback
 * for skills that are not in any catalog.
 */
export const catalogIconKeys = [
  "chart",
  "code",
  "diagram",
  "document",
  "image",
  "layers",
  "mail",
  "notes",
  "palette",
  "presentation",
  "puzzle",
  "report",
  "route",
  "sheet",
  "sparkles",
] as const;

export type CatalogIcon = (typeof catalogIconKeys)[number];

/** Display metadata of a skill on the skills pages. Text fields are message keys. */
export type CatalogSkill = {
  category: SkillCategory;
  capabilities: string[];
  description: string;
  displayName: string;
  icon: CatalogIcon;
  name: string;
  source: string;
  sourceType: "official" | "enterprise";
  version: string;
};

/**
 * The skills that ship with piwork. A leaf on purpose: the manifest and the
 * display catalog are read in the browser and by the sync, so nothing here
 * touches the filesystem or the database. The source of truth of each skill
 * is `system-skills/<name>/SKILL.md`; see `system-skills/README.md`.
 */
export type SystemSkillDefinition = {
  /** Skill ID. Equals the directory name and the SKILL.md frontmatter name. */
  name: string;
  /** IDs of earlier builds this skill replaces, such as a renamed predecessor. */
  replaces?: readonly string[];
};

/** Display order of the built-in skills. */
export const systemSkills: readonly SystemSkillDefinition[] = [
  { name: "office-routing" },
  { name: "office-documents" },
  { name: "pdf-reading", replaces: ["pdf"] },
  { name: "image-processing" },
  { name: "image-generation", replaces: ["piwork-image-generation"] },
  { name: "brand-design", replaces: ["piwork-brand-design"] },
  { name: "image-generation-core", replaces: ["piwork-creative-core"] },
  { name: "skill-creator" },
];

export function isSystemSkill(name: string): boolean {
  return systemSkills.some((definition) => definition.name === name);
}

/** Message namespace of a system skill's display metadata, or null. */
export function systemSkillMessagePrefix(name: string): string | null {
  if (!isSystemSkill(name)) {
    return null;
  }
  return `systemSkills.${name.replaceAll(
    /-([a-z0-9])/g,
    (_, character: string) => character.toUpperCase()
  )}`;
}

function entry(
  name: string,
  category: CatalogSkill["category"],
  icon: CatalogSkill["icon"]
): CatalogSkill {
  const prefix = systemSkillMessagePrefix(name);
  if (!prefix) {
    throw new Error(`Unknown system skill "${name}".`);
  }
  return {
    capabilities: [1, 2, 3].map(
      (index) => `${prefix}.capability${index}` as const
    ),
    category,
    description: `${prefix}.description`,
    displayName: `${prefix}.displayName`,
    icon,
    name,
    source: "skills.sourceSystem",
    sourceType: "official",
    // Filled from the installed record when the skill is listed.
    version: "",
  };
}

/** Display metadata of the built-in skills for the skills pages. */
export const systemSkillCatalog: readonly CatalogSkill[] = [
  entry("office-routing", "common.productivity", "route"),
  entry("office-documents", "common.productivity", "sheet"),
  entry("pdf-reading", "common.productivity", "document"),
  entry("image-processing", "common.efficiency", "image"),
  entry("image-generation", "common.contentCreation", "sparkles"),
  entry("brand-design", "common.contentCreation", "palette"),
  entry("image-generation-core", "common.contentCreation", "layers"),
  entry("skill-creator", "common.developerTools", "puzzle"),
];

/**
 * Replaces the stored display text of system skills with localized copy. The
 * stored description is the model-facing routing text; pages show a short
 * sentence in the visitor's language instead.
 */
export function localizeSystemSkillSummaries(
  skills: readonly ProjectSkillSummary[],
  t: (key: string) => string
): ProjectSkillSummary[] {
  return skills.map((skill) => {
    const prefix =
      skill.source === "system" ? systemSkillMessagePrefix(skill.name) : null;
    return prefix
      ? {
          ...skill,
          description: t(`${prefix}.description`),
          displayName: t(`${prefix}.displayName`),
        }
      : skill;
  });
}
