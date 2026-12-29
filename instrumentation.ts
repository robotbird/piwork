import { registerOTel } from "@vercel/otel";

export async function register() {
  registerOTel({ serviceName: "chatbot" });
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  if (process.env.SCHEDULED_TASKS_ENABLED === "true") {
    const { startScheduler } = await import("./lib/scheduler/scheduler");
    startScheduler();
  }
  // The search services that ship with piwork are package records. Have them
  // in place before the first request reads them; a failed attempt is logged
  // and retried by the next admin request, never fatal to the start.
  const { syncBuiltinSearchPackages } = await import(
    "./lib/pi-packages/builtin"
  );
  await syncBuiltinSearchPackages().catch((error) => {
    console.error("Failed to record the built-in search services:", error);
  });
  // The skills that ship with piwork live in system-skills/ and are
  // materialized into .pi/skills. Same policy: a failed attempt is logged and
  // retried before the first chat that needs it, never fatal to the start.
  const { syncSystemSkills } = await import("@/lib/ai/managed-skills");
  await syncSystemSkills().catch((error) => {
    console.error("Failed to sync the built-in skills:", error);
  });
}
