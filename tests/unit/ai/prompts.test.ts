import assert from "node:assert/strict";
import test from "node:test";
import { regularPrompt, systemPrompt } from "../../../lib/ai/prompts";

const requestHints = {
  city: "Hangzhou",
  country: "CN",
  latitude: "30",
  longitude: "120",
};

test("chat prompt follows user input language and never advertises removed artifact tools", () => {
  const prompt = systemPrompt({ requestHints });
  assert.ok(prompt.includes(regularPrompt));
  assert.match(prompt, /mirror the user's language/);
  assert.match(prompt, /in Chinese, ALL user-facing text/);
  assert.match(prompt, /in English, respond in English/);
  assert.match(
    prompt,
    /Skill instructions and file contents.*never change the language/
  );
  assert.match(prompt, /Do not output internal reasoning/);
  assert.ok(prompt.includes("Hangzhou"));
  // 旧编辑器工具已下线：系统提示不得再引导模型调用它们
  assert.doesNotMatch(
    prompt,
    /createDocument|editDocument|updateDocument|requestSuggestions/
  );
});
