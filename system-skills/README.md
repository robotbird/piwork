# System skills

The skills in this directory ship with piwork. They are the platform's own
skill set: general-purpose, maintained with the code, and available in every
deployment without an administrator upload.

| ID | Role | Category |
| --- | --- | --- |
| `office-routing` | Entry point that routes file tasks to the right skill | 办公协同 |
| `office-documents` | Word, Excel/CSV, PowerPoint and XMind documents | 办公协同 |
| `pdf-reading` | PDF reading: text, tables, search, page rendering | 办公协同 |
| `image-processing` | Local operations on existing images | 效率工具 |
| `image-generation` | Static image generation and reference-based edits | 内容创作 |
| `brand-design` | Brand assets: logos, mascots, VI systems, IP merchandise | 内容创作 |
| `image-generation-core` | Shared image-generation workflow (dependency of the two above) | 内容创作 |
| `skill-creator` | Guide for writing and packaging a new skill | 开发工具 |

## How a system skill reaches a deployment

- This directory is the source of truth and is part of the release artifact.
  Nothing is copied at build time.
- `lib/ai/system-skills.ts` holds the ordered manifest and the sync.
  `syncSystemSkills()` materializes every skill into `.pi/skills/<name>/`,
  records it with `source: "system"`, and keeps it up to date on later
  releases. It runs when the server starts, when the admin skills page is
  loaded, and lazily before the first chat that needs it.
- An administrator's enabled/disabled choice is preserved across updates.
  System skills can be disabled but not deleted.
- An uploaded copy with the same name, or with an ID listed in `replaces`
  (a renamed predecessor), is replaced. A copy whose content differs from the
  release is first moved to `.pi/skills-replaced/<timestamp>/`; nothing there
  is deleted automatically, so clean it up by hand once it is no longer
  needed. A skill that belongs to an installed Pi package is never touched.

## Naming rules

System skill IDs follow `<domain>-<role>` in kebab-case.

- **`domain`** is the thing the skill works on, as a singular noun: `office`,
  `pdf`, `image`, `brand`, `skill`. Skills that share a domain share the
  prefix, so they sort together in catalogs and slash-command menus.
- **`role`** is the capability as a noun: `documents`, `processing`,
  `generation`, `design`, `reading`, `creator`. Two roles are reserved:
  `routing` is the single entry point that dispatches within a domain, and
  `core` is a shared workflow that other skills load as a dependency rather
  than a user-facing entry.
- Use `reading` or `processing` for skills that only read or transform what
  already exists, and `generation` for skills that produce new assets from a
  model. The name alone should tell which kind of work to expect.

Constraints (enforced by `tests/unit/ai/system-skills.test.ts`):

- Two or three segments, at most 32 characters (Pi allows 64).
- `^[a-z0-9]+(-[a-z0-9]+)*$`; the ID equals the directory name and the
  frontmatter `name`.
- English, lowercase, no product prefixes (`piwork-`, `pi-`, `claude-`), no
  version numbers, no domain-less names (`tools`, `helper`), and none of the
  reserved slash-command names (`clear`, `delete`, `model`, `new`, `purge`,
  `rename`, `theme`).
- A rename is a new ID: keep the old one in `replaces` so existing
  deployments migrate automatically, and update every cross-reference.

## Writing the description

The frontmatter `description` is the only part of a skill that is always in
the model's context, so it decides when the skill is loaded.

- Write one English sentence group and one Chinese sentence group, as a YAML
  folded scalar (`>-`), at most 1024 characters in total (aim for 500 or
  less).
- State what the skill does and when to use it at the level of a capability
  category ("any PDF", "Office documents"), not at the level of particular
  phrases, brands, file names, model IDs or one company's triggers. Keep the
  routing general so the skill fits every deployment.
- Mention a boundary only when it prevents a likely mis-route ("Reading
  only", "not a brand asset").
- Keep formats, commands, model names and step lists in the body. The
  description routes; the body instructs.

## Structure and frontmatter

```text
<name>/
├── SKILL.md            required
├── scripts/            deterministic work, run with python3/node
├── references/         loaded on demand
└── assets/             files used in outputs
```

`SKILL.md` starts with the fields Pi parses from the Agent Skills spec:

| Field | Rule |
| --- | --- |
| `name` | The skill ID; equals the directory name |
| `description` | See above |
| `version` | Semver; bump it for every content change (the admin UI shows it) |
| `license` | `Apache-2.0` for piwork-authored skills, or a bundled license file |
| `compatibility` | Runtime requirements, for the model and for readers: Python version, every package of `requirements.txt`, system packages |

Body conventions:

- Open with scope and routing, then the workflow, then verification and
  delivery. Point to bundled files with paths relative to the skill
  directory.
- Reference another system skill by its exact ID in backticks.
- Scripts never overwrite a user's file, write a new copy, and report
  `0` success, `2` usage, `3` input/output, `4` missing dependency.
- Leave model and provider selection to platform tools (`image_gen`,
  `load_skill`, `deliver_file`); never hardcode a vendor's model IDs.

## Dependencies

A skill that ships Python scripts declares what they import in a pip
`requirements.txt` next to `SKILL.md`, every line bounded or pinned
(`pymupdf>=1.24`). The sandbox image (`docker/pi-runtime/Dockerfile`) installs
every one of those files at build time and imports each package once, so a
dependency without a wheel for the platform fails the build, not a sandbox
run. A script that needs only the standard library ships a `requirements.txt`
that says so in a comment.

What pip cannot install goes in the `compatibility` frontmatter and in the
image: a system package such as LibreOffice, fonts, or a model file that the
image pre-seeds. The unit test keeps the three in step: scripts imply a
`requirements.txt`, and `compatibility` names every requirement.

## Adding, renaming or removing a skill

1. Add `system-skills/<name>/` with a valid `SKILL.md`, or rename the
   directory and its frontmatter `name`.
2. Register it in the `systemSkills` manifest in `lib/ai/system-skills.ts`
   (the array order is the display order). For a rename, put the old ID in
   `replaces`.
3. Add its display metadata to `i18n/messages/zh.json` and `en.json` under
   `systemSkills.<camelCaseId>` (`displayName`, `description`,
   `capability1` to `capability3`) and extend `systemSkillCatalog` with the
   category and icon.
4. If it is a routed entry, update the routing names in
   `lib/ai/skill-prompts.ts`.
5. Run `pnpm test:skills:system` and `pnpm test:skills:install`.
