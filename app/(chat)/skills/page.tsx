import { Suspense } from "react";
import { SkillList } from "@/components/chat/skill-list";
import { loadManagedProjectSkillSummaries } from "@/lib/ai/managed-skills";
import { systemSkillCatalog } from "@/lib/ai/system-skill-catalog";

export default function SkillsPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-background" />}>
      <SkillsContent />
    </Suspense>
  );
}

async function SkillsContent() {
  const { skills } = await loadManagedProjectSkillSummaries({
    enabledOnly: true,
  });

  return (
    <main className="min-h-dvh border-l border-border bg-background">
      <SkillList catalog={systemSkillCatalog} skills={skills} />
    </main>
  );
}
