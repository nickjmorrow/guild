import { test } from "node:test";
import assert from "node:assert/strict";
import { cliArgs, makeAsk, NOT_SIGNED_IN, OPUS, parseJsonReply } from "./claude.ts";

type Call = { cmd: string; args: string[]; stdin: string };

function fakeRun(stdout: string, calls: Call[] = []) {
  return async (cmd: string, args: string[], stdin: string) => {
    calls.push({ cmd, args, stdin });
    return { stdout, stderr: "" };
  };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

test("makeAsk runs claude -p with the prompt on stdin and returns the result text", async () => {
  const calls: Call[] = [];
  const ask = makeAsk(fakeRun('[claude-code:unrecognized_model] {"model":"x"}\n{"type":"result","is_error":false,"result":"  Drafted.  "}', calls));
  assert.equal(await ask({ model: "claude-sonnet-5-5", system: "Be brief.", user: "Draft it" }), "Drafted.");
  const [call] = calls;
  assert.equal(call.cmd, "claude");
  assert.equal(call.stdin, "Draft it");
  assert.equal(call.args[0], "-p");
  assert.equal(flag(call.args, "--model"), "claude-sonnet-5-5");
  assert.equal(flag(call.args, "--system-prompt"), "Be brief.");
  assert.equal(flag(call.args, "--tools"), "");
  assert.equal(flag(call.args, "--effort"), "medium");
  assert.ok(call.args.includes("--strict-mcp-config"));
  assert.equal(flag(call.args, "--json-schema"), undefined);
});

test("json asks for bare JSON; a schema becomes --json-schema and the structured output comes back as JSON", async () => {
  assert.equal(flag(cliArgs({ model: OPUS, system: "S", json: true }), "--system-prompt"), "S\n\nReply with JSON only.");
  assert.equal(flag(cliArgs({ model: OPUS, system: "S", json: true }), "--effort"), "high");
  const schema = { type: "object", properties: { a: { type: "integer" } } };
  const calls: Call[] = [];
  const ask = makeAsk(fakeRun('{"type":"result","is_error":false,"result":"{\\"a\\": 1}","structured_output":{"a":1}}', calls));
  assert.equal(await ask({ model: "claude-haiku-5-5", system: "S", user: "u", json: true, schema }), '{"a":1}');
  assert.equal(flag(calls[0].args, "--json-schema"), JSON.stringify(schema));
  assert.equal(flag(calls[0].args, "--system-prompt"), "S");
});

test("webSearch turns on the WebSearch tool with enough turns for each use", () => {
  const args = cliArgs({ model: "claude-sonnet-5-5", system: "S", webSearch: { maxUses: 3, tool: "web_search_20250305" } });
  assert.equal(flag(args, "--tools"), "WebSearch");
  assert.equal(flag(args, "--allowedTools"), "WebSearch");
  assert.equal(flag(args, "--max-turns"), "7");
});

test("a CLI error is thrown; not being logged in gets its own message", async () => {
  const signedOut = makeAsk(fakeRun('{"type":"result","is_error":true,"result":"Not logged in · Please run /login"}'));
  await assert.rejects(signedOut({ model: "m", system: "s", user: "u" }), { message: NOT_SIGNED_IN });
  const failed = makeAsk(fakeRun('{"type":"result","is_error":true,"result":"rate limited"}'));
  await assert.rejects(failed({ model: "m", system: "s", user: "u" }), { message: "claude failed: rate limited" });
  const exited = makeAsk(async () => {
    throw Object.assign(new Error("Command failed"), { stdout: "", stderr: "claude: command not found\n" });
  });
  await assert.rejects(exited({ model: "m", system: "s", user: "u" }), { message: "claude failed: claude: command not found" });
  const exitedWithJson = makeAsk(async () => {
    throw Object.assign(new Error("Command failed"), { stdout: '{"type":"result","is_error":true,"result":"Not logged in"}', stderr: "" });
  });
  await assert.rejects(exitedWithJson({ model: "m", system: "s", user: "u" }), { message: NOT_SIGNED_IN });
});

test("parseJsonReply accepts bare and fenced JSON", () => {
  assert.deepEqual(parseJsonReply('{"a":1}', "x"), { a: 1 });
  assert.deepEqual(parseJsonReply('```json\n{"a":2}\n```', "x"), { a: 2 });
  assert.deepEqual(parseJsonReply('Sure, here it is:\n```json\n{"a":3}\n```\nDone.', "x"), { a: 3 });
  assert.throws(
    () => parseJsonReply("nope " + "z".repeat(300), "fill"),
    (e: Error) => e.message.startsWith("Claude returned invalid JSON for fill: nope ") && e.message.length < 260,
  );
});
