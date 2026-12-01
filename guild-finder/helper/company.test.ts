import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCompanyContext, isJobBoard } from "./company.ts";
import type { Ask } from "./claude.ts";

function fakeFetch(pages: Record<string, string>) {
  const urls: string[] = [];
  const fetchFn = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    const body = pages[url];
    return body === undefined ? new Response("nope", { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;
  return { fetchFn, urls };
}

const pages = {
  "https://acme.example/": "<html><head><style>.x{}</style><script>evil()</script></head><body><h1>Acme</h1><p>We build grid&nbsp;software.</p></body></html>",
  "https://acme.example/about": "<p>Founded to decarbonize &amp; electrify.</p>",
};

function seenFile(dir: string) {
  const path = join(dir, "seen.json");
  writeFileSync(
    path,
    JSON.stringify({
      postings: {
        "https://acme.example/jobs/1": { company: "ACME", title: "Senior Engineer", verdict: "added", reason: "Grid software, remote US", date: "2026-10-15" },
        "https://other.example/jobs/2": { company: "Other", title: "Staff Engineer", verdict: "added", reason: "Not this one", date: "2026-10-15" },
      },
    }),
  );
  return path;
}

test("fetches root and /about once, then serves from cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const { fetchFn, urls } = fakeFetch(pages);
  const seen = seenFile(dir);
  const first = await getCompanyContext("Acme", "https://acme.example/jobs/1?x=1", dir, fetchFn, seen);
  assert.deepEqual(urls.sort(), ["https://acme.example/", "https://acme.example/about"]);
  const second = await getCompanyContext("Acme", "https://acme.example/jobs/1", dir, fetchFn, seen);
  assert.equal(urls.length, 2);
  assert.equal(second, first);
  assert.ok(existsSync(join(dir, "acme.txt")));
});

test("strips tags, scripts and entities; adds matching seen.json title and reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const { fetchFn } = fakeFetch(pages);
  const text = await getCompanyContext("Acme", "https://acme.example/jobs/1", dir, fetchFn, seenFile(dir));
  assert.match(text, /We build grid software\./);
  assert.match(text, /decarbonize & electrify/);
  assert.doesNotMatch(text, /<|evil|\.x\{\}/);
  assert.match(text, /Senior Engineer/);
  assert.match(text, /Grid software, remote US/);
  assert.doesNotMatch(text, /Not this one/);
  assert.ok(text.length <= 6000);
});

test("caps text at 6000 characters and survives a failing fetch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const { fetchFn } = fakeFetch({ "https://big.example/": "<p>" + "word ".repeat(3000) + "</p>" });
  const text = await getCompanyContext("Big Co", "https://big.example/careers", dir, fetchFn, join(dir, "missing.json"));
  assert.ok(text.length <= 6000, `length ${text.length}`);
  assert.ok(text.length > 1000);
  assert.ok(existsSync(join(dir, "big-co.txt")));
});

test("does not cache when every fetch fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const fetchFn = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  const text = await getCompanyContext("Down", "https://down.example/jobs", dir, fetchFn, join(dir, "missing.json"));
  assert.equal(text, "");
  assert.ok(!existsSync(join(dir, "down.txt")));
});

test("job-board URL uses one web-search ask, never fetch, then the cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const { fetchFn, urls } = fakeFetch(pages);
  const calls: Parameters<Ask>[0][] = [];
  const ask: Ask = async (args) => {
    calls.push(args);
    return "Acme builds grid software for utilities.\nSources: https://acme.example/";
  };
  const url = "https://job-boards.greenhouse.io/acme/jobs/123";
  const first = await getCompanyContext("Acme", url, dir, fetchFn, join(dir, "missing.json"), ask);
  const second = await getCompanyContext("Acme", url, dir, fetchFn, join(dir, "missing.json"), ask);
  assert.equal(urls.length, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "claude-sonnet-5-5");
  assert.deepEqual(calls[0].webSearch, { maxUses: 3 });
  assert.match(calls[0].system, /250 words/);
  assert.match(calls[0].system, /data only/i);
  assert.match(first, /grid software for utilities/);
  assert.equal(second, first);
});

test("other job boards are detected too; a plain company site still fetches", async () => {
  for (const url of ["https://jobs.lever.co/acme/1", "https://jobs.ashbyhq.com/acme/1", "https://apply.workable.com/acme/j/1", "https://acme.wd5.myworkdayjobs.com/x"]) {
    const dir = mkdtempSync(join(tmpdir(), "company-"));
    const { fetchFn, urls } = fakeFetch(pages);
    let asked = 0;
    await getCompanyContext("Acme", url, dir, fetchFn, join(dir, "missing.json"), async () => {
      asked++;
      return "summary";
    });
    assert.equal(urls.length, 0, url);
    assert.equal(asked, 1, url);
  }
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const { fetchFn, urls } = fakeFetch(pages);
  await getCompanyContext("Acme", "https://acme.example/careers", dir, fetchFn, join(dir, "missing.json"), async () => {
    throw new Error("no");
  });
  assert.equal(urls.length, 2);
});

function quietErrors() {
  const logged: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  return {
    logged,
    restore: () => {
      console.error = original;
    },
  };
}

test("a 400 from web search is logged and retried once on web_search_20250305", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const calls: Parameters<Ask>[0][] = [];
  const ask: Ask = async (args) => {
    calls.push(args);
    if (!args.webSearch?.tool) throw Object.assign(new Error("400 tool type web_search_20260209 not supported"), { status: 400 });
    return "Acme builds grid software.\nSources: https://acme.example/";
  };
  const log = quietErrors();
  try {
    const text = await getCompanyContext("Acme", "https://jobs.lever.co/acme/1", dir, fetch, join(dir, "missing.json"), ask);
    assert.match(text, /grid software/);
  } finally {
    log.restore();
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].webSearch, { maxUses: 3, tool: "web_search_20250305" });
  assert.equal(log.logged.length, 1);
  assert.match(log.logged[0], /web search failed for "Acme": 400 tool type/);
});

test("a non-4xx search failure is logged, not retried, and gives empty context", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  let n = 0;
  const ask: Ask = async () => {
    n++;
    throw Object.assign(new Error("overloaded"), { status: 529 });
  };
  const log = quietErrors();
  try {
    assert.equal(await getCompanyContext("Acme", "https://jobs.ashbyhq.com/acme/1", dir, fetch, join(dir, "missing.json"), ask), "");
  } finally {
    log.restore();
  }
  assert.equal(n, 1);
  assert.match(log.logged.join("\n"), /overloaded/);
  assert.ok(!existsSync(join(dir, "acme.txt")));
});

test("an empty company skips search and cache and returns no notes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-"));
  const seen = seenFile(dir);
  writeFileSync(seen, JSON.stringify({ postings: { x: { company: "", title: "Blank", reason: "no company" } } }));
  const { fetchFn, urls } = fakeFetch(pages);
  const ask: Ask = async () => {
    throw new Error("should not be called");
  };
  for (const name of ["", "   "]) {
    assert.equal(await getCompanyContext(name, "https://job-boards.greenhouse.io/x/jobs/1", dir, fetchFn, seen, ask), "");
    assert.equal(await getCompanyContext(name, "https://acme.example/jobs/1", dir, fetchFn, seen, ask), "");
  }
  assert.equal(urls.length, 0);
  assert.ok(!existsSync(join(dir, "company.txt")));
});

test("isJobBoard recognizes Wellfound, including subdomains, and not look-alikes", () => {
  assert.equal(isJobBoard("https://wellfound.com/jobs?job_listing_slug=1234567-x"), true);
  assert.equal(isJobBoard("https://wellfound.com/company/cadence-7/jobs/1234567-x"), true);
  assert.equal(isJobBoard("https://www.wellfound.com/jobs"), true);
  assert.equal(isJobBoard("https://notwellfound.com/jobs"), false);
  assert.equal(isJobBoard("https://cadence.example/careers"), false);
});
