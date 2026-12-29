"use client";

import {
  BadgeCheckIcon,
  BarChart3Icon,
  BookOpenTextIcon,
  BoxIcon,
  BracesIcon,
  CheckIcon,
  FileTextIcon,
  ImageIcon,
  LayersIcon,
  MailIcon,
  PaletteIcon,
  PresentationIcon,
  PuzzleIcon,
  RouteIcon,
  SearchIcon,
  SheetIcon,
  SparklesIcon,
  WandSparklesIcon,
} from "lucide-react";
import {
  type ComponentType,
  type MouseEvent,
  useCallback,
  useMemo,
  useState,
} from "react";
import { usePreferences } from "@/components/preferences-provider";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  ALL_SKILLS_CATEGORY,
  type CatalogIcon,
  type CatalogSkill,
  skillCategories,
} from "@/lib/ai/system-skill-catalog";
import { cn } from "@/lib/utils";

type SkillSummary = {
  description: string;
  displayName: string;
  name: string;
  version?: string;
};

const iconMap: Record<CatalogIcon, ComponentType<{ className?: string }>> = {
  chart: BarChart3Icon,
  code: BracesIcon,
  document: FileTextIcon,
  image: ImageIcon,
  layers: LayersIcon,
  mail: MailIcon,
  palette: PaletteIcon,
  presentation: PresentationIcon,
  puzzle: PuzzleIcon,
  report: BookOpenTextIcon,
  route: RouteIcon,
  sheet: SheetIcon,
  sparkles: WandSparklesIcon,
};

/** What the skills page shows for a skill it only knows from its record. */
function fallbackSkill(skill: SkillSummary): CatalogSkill {
  return {
    capabilities: [
      "skillDisplay.followWorkflow",
      "skillDisplay.loadResources",
      "skillDisplay.invoke",
    ],
    category: "common.efficiency",
    description: skill.description,
    displayName: skill.displayName,
    icon: "document",
    name: skill.name,
    source: "skillDisplay.enterprise",
    sourceType: "enterprise",
    version: "skillDisplay.local",
  };
}

/** The skills available in chat, for the people who use them. Read-only. */
export function SkillList({
  catalog,
  skills,
}: {
  catalog: readonly CatalogSkill[];
  skills: SkillSummary[];
}) {
  const { t } = usePreferences();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>(ALL_SKILLS_CATEGORY);
  const [selectedSkill, setSelectedSkill] = useState<CatalogSkill | null>(null);

  const items = useMemo(
    () =>
      skills.map((skill) => {
        const known =
          catalog.find((item) => item.name === skill.name) ??
          fallbackSkill(skill);
        return {
          ...known,
          description: skill.description,
          displayName: skill.displayName,
          version: skill.version || known.version,
        };
      }),
    [catalog, skills]
  );

  const filteredSkills = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return items.filter((skill) => {
      const matchesCategory =
        category === ALL_SKILLS_CATEGORY || skill.category === category;
      const matchesQuery =
        !normalized ||
        [
          skill.displayName,
          t(skill.displayName),
          skill.name,
          skill.description,
          t(skill.description),
          skill.source,
          t(skill.source),
        ].some((value) => value.toLocaleLowerCase().includes(normalized));
      return matchesCategory && matchesQuery;
    });
  }, [category, items, query, t]);

  const handleQueryChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setQuery(event.currentTarget.value),
    []
  );
  const handleCategoryClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) =>
      setCategory(event.currentTarget.dataset.category ?? ALL_SKILLS_CATEGORY),
    []
  );
  const handleOpenSkill = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const skill = items.find(
        (item) => item.name === event.currentTarget.dataset.skillName
      );
      if (skill) {
        setSelectedSkill(skill);
      }
    },
    [items]
  );
  const handleDetailOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setSelectedSkill(null);
    }
  }, []);

  return (
    <section className="min-w-0 px-5 py-7 sm:px-8 lg:px-10 lg:py-9 xl:px-14">
      <div className="mx-auto max-w-[1180px]">
        <header className="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="grid size-9 place-items-center rounded-md bg-primary/10 text-primary">
                <SparklesIcon className="size-4" />
              </span>
              <h1 className="text-heading-lg text-foreground">
                {t("skills.skill")}
              </h1>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {t("skills.discoverAndUseAiSkillsToExpand")}
            </p>
          </div>
          <div className="relative w-full xl:max-w-[430px]">
            <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("skills.searchSkills")}
              className="pl-10 text-sm shadow-none"
              onChange={handleQueryChange}
              placeholder={t("skills.searchSkillsFeaturesOrSources")}
              value={query}
            />
          </div>
        </header>

        <div className="mt-7 border-b border-border">
          <span className="relative flex h-11 items-center text-[15px] font-medium text-primary">
            {t("skills.skillList")} {skills.length}
            <span className="absolute inset-x-0 bottom-[-1px] h-0.5 rounded-full bg-primary" />
          </span>
        </div>

        <fieldset className="mt-4 flex gap-2 overflow-x-auto pb-1 no-scrollbar">
          <legend className="sr-only">{t("skills.skillCategories")}</legend>
          {[ALL_SKILLS_CATEGORY, ...skillCategories].map((item) => (
            <button
              aria-pressed={category === item}
              className={cn(
                "h-9 shrink-0 rounded-md border px-4 text-sm transition-colors",
                category === item
                  ? "border-primary/35 bg-primary/10 font-medium text-primary"
                  : "border-border bg-card text-muted-foreground hover:border-[var(--hairline-strong)] hover:text-foreground"
              )}
              data-category={item}
              key={item}
              onClick={handleCategoryClick}
              type="button"
            >
              {t(item)}
            </button>
          ))}
        </fieldset>

        {filteredSkills.length > 0 ? (
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filteredSkills.map((skill) => (
              <SkillCard
                key={skill.name}
                onOpen={handleOpenSkill}
                skill={skill}
              />
            ))}
          </div>
        ) : (
          <div className="mt-5 flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--hairline-strong)] bg-card text-center">
            <span className="grid size-12 place-items-center rounded-xl bg-muted text-muted-foreground">
              <BoxIcon className="size-5" />
            </span>
            <p className="mt-4 text-sm font-medium text-foreground">
              {skills.length === 0
                ? t("skills.noEnterpriseSkillsYet")
                : t("skills.noMatchingSkills")}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {skills.length === 0
                ? t("skills.askAnAdministratorToUploadAndEnable")
                : t("skills.tryOtherKeywordsOrCategories")}
            </p>
          </div>
        )}
      </div>

      <SkillDetailDialog
        onOpenChange={handleDetailOpenChange}
        skill={selectedSkill}
      />
    </section>
  );
}

function SkillCard({
  onOpen,
  skill,
}: {
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  skill: CatalogSkill;
}) {
  const { t } = usePreferences();
  const Icon = iconMap[skill.icon];
  return (
    <article className="group relative min-h-[174px] rounded-xl border border-border bg-card p-5 transition-colors hover:border-[var(--hairline-strong)]">
      <button
        aria-label={`${t("skills.viewDetails", { name: t(skill.displayName) })}`}
        className="absolute inset-0 rounded-xl focus-visible:ring-2 focus-visible:ring-primary/30"
        data-skill-name={skill.name}
        onClick={onOpen}
        type="button"
      />
      <div className="pointer-events-none relative flex items-start gap-3.5">
        <SkillIcon icon={Icon} name={skill.name} />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex items-center gap-1.5">
            <h2 className="truncate text-[15px] font-medium text-foreground">
              {t(skill.displayName)}
            </h2>
            {skill.sourceType === "official" ? (
              <BadgeCheckIcon
                aria-label={t("skills.official")}
                className="size-4 shrink-0 fill-primary/10 text-primary"
              />
            ) : null}
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {t(skill.source)}
          </p>
        </div>
      </div>
      <p className="pointer-events-none relative mt-3 line-clamp-2 min-h-10 text-sm leading-5 text-muted-foreground">
        {t(skill.description)}
      </p>
      <div className="pointer-events-none relative mt-4 flex items-center justify-between">
        <span className="rounded-md bg-muted px-2 py-1 text-[11px] text-muted-foreground">
          {t(skill.category)}
        </span>
      </div>
    </article>
  );
}

function SkillIcon({
  icon: Icon,
  name,
}: {
  icon: ComponentType<{ className?: string }>;
  name: string;
}) {
  const palettes = [
    "bg-primary/10 text-primary",
    "bg-muted text-foreground",
    "bg-muted text-foreground",
    "bg-muted text-foreground",
  ];
  const palette = palettes[name.length % palettes.length];
  return (
    <span
      className={cn(
        "grid size-11 shrink-0 place-items-center rounded-xl",
        palette
      )}
    >
      <Icon className="size-[21px]" />
    </span>
  );
}

function SkillDetailDialog({
  onOpenChange,
  skill,
}: {
  onOpenChange: (open: boolean) => void;
  skill: CatalogSkill | null;
}) {
  const Icon = skill ? iconMap[skill.icon] : FileTextIcon;
  const { t } = usePreferences();
  return (
    <Dialog onOpenChange={onOpenChange} open={Boolean(skill)}>
      <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden bg-card p-0 sm:max-w-[620px]">
        {skill ? (
          <>
            <div className="shrink-0 border-b border-border px-6 pb-6 pt-7 sm:px-7">
              <DialogHeader className="pr-8">
                <div className="flex items-start gap-4">
                  <SkillIcon icon={Icon} name={skill.name} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <DialogTitle className="text-xl font-medium text-foreground">
                        {t(skill.displayName)}
                      </DialogTitle>
                      {skill.sourceType === "official" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary">
                          <BadgeCheckIcon className="size-3.5" />
                          {t("skills.official")}
                        </span>
                      ) : null}
                    </div>
                    <DialogDescription className="mt-1.5 text-sm">
                      {t("skills.providedByV", {
                        source: t(skill.source),
                        version: t(skill.version),
                      })}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>
              <p className="mt-5 text-sm leading-6 text-muted-foreground">
                {t(skill.description)}
              </p>
            </div>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-6 sm:px-7">
              <section>
                <h3 className="text-sm font-medium text-foreground">
                  {t("skills.keyCapabilities")}
                </h3>
                <ul className="mt-3 space-y-2.5">
                  {skill.capabilities.map((capability) => (
                    <li
                      className="flex items-start gap-2.5 text-sm leading-5 text-muted-foreground"
                      key={capability}
                    >
                      <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-muted text-link">
                        <CheckIcon className="size-2.5" />
                      </span>
                      {t(capability)}
                    </li>
                  ))}
                </ul>
              </section>
              <section className="grid gap-3 rounded-xl border border-border bg-[var(--canvas-soft)] p-4 text-[12px] sm:grid-cols-3">
                <Meta label={t("skills.category")} value={t(skill.category)} />
                <Meta
                  label={t("skills.scope")}
                  value={t("skills.currentProject")}
                />
                <Meta label={t("skills.skillId")} value={skill.name} />
              </section>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-medium text-foreground">{value}</p>
    </div>
  );
}
