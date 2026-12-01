import { makeAsk, SONNET, OPUS } from "./claude.ts";
const ask = makeAsk();
for (const model of [SONNET, OPUS]) {
  try {
    const r = await ask({ model, system: "Reply with exactly: ok", user: "ping" });
    console.log(model, "->", JSON.stringify(r.slice(0, 40)));
  } catch (e) {
    console.log(model, "ERROR", String((e as Error).message).slice(0, 300));
  }
}
try {
  const r = await ask({
    model: SONNET,
    system: "One sentence, with the source URL.",
    user: "What does the company Anthropic (anthropic.com) do?",
    webSearch: { maxUses: 1 },
  } as any);
  console.log("web_search ->", r.slice(0, 200));
} catch (e) {
  console.log("web_search ERROR", String((e as Error).message).slice(0, 300));
}
