export type BlogBlock =
  | { type: "paragraph"; text: string }
  | { type: "heading"; text: string }
  | { type: "subheading"; text: string }
  | { type: "list"; items: string[] }
  | { type: "code"; title: string; language: string; code: string }
  | {
    type: "metrics";
    items: Array<{ label: string; value: string; detail: string }>;
  };

export type BlogPost = {
  slug: string;
  title: string;
  date: string;
  readingTime: string;
  tags: string[];
  summary: string;
  blocks: BlogBlock[];
};

export const blogPosts: BlogPost[] = [
  {
    slug: "two-tier-v8-coverage-test-caching",
    title: "Two-tier V8 coverage for per-change Deno test caching",
    date: "2026-12-30",
    readingTime: "6 min read",
    tags: ["deno", "v8-coverage", "testing", "caching"],
    summary:
      "Static import graphs still re-run most of a test suite in real codebases. Splitting V8 coverage into executed files and top-level-only skeleton hashes skips around 90% of tests on single-file edits.",
    blocks: [
      {
        type: "paragraph",
        text:
          "Per-change test caching sounds easy until you measure it on a real app. On a 370-test Deno codebase (`prompt2bot`), a static import-graph cache still re-ran 76% of the suite on routine edits.",
      },
      {
        type: "paragraph",
        text:
          "The first suspect was circular imports. There was a 194-file strongly connected component in `server/src/`. Breaking that cycle down to a 100% acyclic DAG helped clarity, yet static blast radius barely moved: 73% of tests still depended on the central bot orchestrator. Even without cycles, a real app forms a bow-tie where one entry module imports most features and most integration tests import that entry module.",
      },
      {
        type: "metrics",
        items: [
          {
            label: "Static DAG blast radius",
            value: "73%",
            detail: "Even after breaking a 194-file cycle to 0 cycles",
          },
          {
            label: "1-file edit skip rate",
            value: "~90%",
            detail: "With two-tier V8 coverage + skeleton hashing",
          },
          {
            label: "Warm cache check",
            value: "50 to 240ms",
            detail: "Across 227 to 370 test files on local + rmmbr KV",
          },
        ],
      },
      {
        type: "heading",
        text: "Why naive V8 coverage still over-invalidates",
      },
      {
        type: "paragraph",
        text:
          "The natural next move is runtime coverage. Deno can dump raw V8 coverage per test file via `--coverage=<dir> --coverage-raw-data-only` with very little overhead. Recording only the files that actually executed during a test sounds like it should collapse the bow-tie immediately.",
      },
      {
        type: "paragraph",
        text:
          "It doesn't, because of how ES modules load. Importing a module always executes its top-level script: declaring constants, creating Zod schemas, wiring helper factories. So V8 marks every transitively imported file as executed (the top-level anonymous function has `count > 0`), even when the test never calls a single function inside that file. On `agent-fomo`, an average test loaded 40.9 repo files while only executing real functions in 16.4 of them. On `prompt2bot`, the gap is even wider.",
      },
      {
        type: "heading",
        text: "Two tiers: full hashes and top-level skeleton hashes",
      },
      {
        type: "paragraph",
        text:
          "V8 coverage gives function-level ranges, not just file hits. For each repo file loaded during a test, there are two distinct cases:",
      },
      {
        type: "list",
        items: [
          "`executedFiles`: at least one non-top-level function (or a range inside a non-root function) ran with `count > 0`. The test actually called code in this file, so the cache stores the full SHA-256 of the file.",
          "`topLevelOnlyFiles`: only the module top-level script ran (`functionName === \"\"` covering the module body) and zero inner functions ran. The test only depended on module load side effects, exports, and top-level bindings.",
        ],
      },
      {
        type: "paragraph",
        text:
          "For `topLevelOnlyFiles`, hashing the full file would still invalidate on every edit inside an uncalled helper. Skipping the file completely would be unsafe because editing a top-level constant, schema, or module-init side effect could change the test outcome.",
      },
      {
        type: "paragraph",
        text:
          "The middle ground is a top-level skeleton hash. A lightweight scanner walks the file, strips comments, and replaces deferred function, arrow, and method bodies with canonical placeholders while leaving imports, exports, top-level declarations, IIFEs, class static blocks, and object/schema literals intact. The cache entry records both the full hash (fast path when the file didn't change at all) and the skeleton hash. If a teammate edits a function body inside a file that a test only imported at top level, the full hash changes, the skeleton hash matches, and the test stays a cache hit. If they touch a top-level constant, type-affecting export, or module-init call, the skeleton hash changes and the test re-runs.",
      },
      {
        type: "heading",
        text: "Handling non-JS inputs and shared CI caches",
      },
      {
        type: "paragraph",
        text:
          "V8 only sees JavaScript and TypeScript modules. Tests also read fixture files, templates, environment variables, and directory globs. The runner handles those alongside V8 coverage:",
      },
      {
        type: "list",
        items: [
          "Static fixture extraction scans executed files for `new URL(..., import.meta.url)` and hashes the referenced assets.",
          "Declarative `globPolicies` hash file lists for structural tests that walk directories (for example, checking that every route or blog post is registered).",
          "Environment and runtime fingerprints hash the Deno version, `deno.json`, `deno.lock`, and tracked env keys so a runtime upgrade or lockfile bump invalidates cleanly.",
          "Local `.test-cache/v1` entries are mirrored to `rmmbr` remote KV via batched `kvMget` on startup and fire-and-forget `kvSet` on pass, so fresh CI runners and teammates share cache hits without waiting for GitHub Actions cache propagation.",
        ],
      },
      {
        type: "heading",
        text: "Using @uri/rmmbr/test-cache in a Deno repo",
      },
      {
        type: "paragraph",
        text:
          "This runner now lives in `@uri/rmmbr@0.2.0` under the `./test-cache` subpath export. A repo wires it up in a small script and points a `deno.json` task at it:",
      },
      {
        type: "code",
        title: "scripts/runCachedTests.ts",
        language: "typescript",
        code: `import { runCachedTestsCli } from "jsr:@uri/rmmbr@0.2.0/test-cache";

await runCachedTestsCli({
  cacheId: "my-app-test-cache-v1",
  excludePathPrefixes: ["web/tests/"],
  trackedEnvKeys: ["NODE_ENV", "RUN_LIVE_TESTS"],
  denoTestArgs: ["--no-check", "-A"],
});`,
      },
      {
        type: "paragraph",
        text:
          "Run `deno run -A scripts/runCachedTests.ts --stats` once to populate local and remote entries. On a warm run with no changes, all cache checks finish in 50 to 240ms. On a typical single-file feature change, around 90% of tests never spawn a Deno subprocess at all.",
      },
      {
        type: "paragraph",
        text:
          "The full source is in [uriva/rmmbr on GitHub](https://github.com/uriva/rmmbr) and published at [@uri/rmmbr on JSR](https://jsr.io/@uri/rmmbr).",
      },
    ],
  },
  {
    slug: "hybrid-l1-disk-and-redis-pipelining",
    title: "Hybrid L1 disk caching and single-socket Redis pipelining",
    date: "2026-12-30",
    readingTime: "5 min read",
    tags: ["rmmbr", "cloudflare-workers", "redis", "performance"],
    summary:
      "67 cached HTTP lookups totaling 324 KB still added 88 seconds of wall time in CI. Adding an atomic per-key L1 disk layer and pipelining the Worker down to one Redis socket fixed both sides.",
    blocks: [
      {
        type: "paragraph",
        text:
          "Remote caching hides multi-second LLM and geocoding calls behind a cheap lookup, until you run hundreds of tests in CI and the cache round trips become the slow part.",
      },
      {
        type: "paragraph",
        text:
          "Profiling `find-scene`'s test suite made the problem obvious. The suite hit 67 cached `rmmbr` entries totaling just 324 KB of payload, yet those lookups accounted for 88 seconds of wall time and 171 seconds of cumulative CPU across parallel test workers. The data was tiny, the network chatter wasn't.",
      },
      {
        type: "metrics",
        items: [
          {
            label: "find-scene cached data",
            value: "67 entries / 324 KB",
            detail: "Previously cost 88s wall (171s CPU) over remote HTTP",
          },
          {
            label: "Worker Redis sockets",
            value: "4 -> 1 per request",
            detail: "Pipelined over a single TCP connection on Cloudflare Workers",
          },
          {
            label: "L1 disk writes",
            value: "tmp + rename",
            detail: "Per-key files, safe under deno test --parallel",
          },
        ],
      },
      {
        type: "heading",
        text: "Client side: atomic per-key L1 disk cache",
      },
      {
        type: "paragraph",
        text:
          "The original local cache mode in `rmmbr` stored an entire namespace in one JSON file (`.rmmbr/<name>.json`). That breaks as soon as two `deno test --parallel` workers write at the same time: one process truncates or overwrites the other's update.",
      },
      {
        type: "paragraph",
        text:
          "In `@uri/rmmbr@0.2.0`, remote-backed caches can opt into a hybrid L1 disk layer via `localDir` (or `RMMBR_LOCAL_DIR` in the environment). Reads check in-memory LRU first, then disk, then remote `rmmbr.net`. A remote hit backfills disk automatically so the next test process never touches the network.",
      },
      {
        type: "list",
        items: [
          "One file per key at `<localDir>/<cacheId>/<sha256(key)>.json`, eliminating read-modify-write races across workers.",
          "Atomic writes via a random `.tmp` sibling followed by `Deno.rename`, so concurrent readers never see half-written JSON.",
          "TTL metadata stored alongside the value, and client-side encryption preserved on disk when `encryptionKey` is configured.",
          "In GitHub Actions, caching `RMMBR_LOCAL_DIR` turns those 67 remote lookups into sub-millisecond local reads.",
        ],
      },
      {
        type: "code",
        title: "Hybrid L1 disk + remote cache in @uri/rmmbr@0.2.0",
        language: "typescript",
        code: `import { cache } from "jsr:@uri/rmmbr@0.2.0";

const cachedGeocode = cache({
  cacheId: "geo-v1",
  url: "https://rmmbr.net",
  token: Deno.env.get("RMMBR_TOKEN")!,
  localDir: ".rmmbr-cache", // or set RMMBR_LOCAL_DIR in CI
  ttl: 60 * 60 * 24 * 365,
})(async (query: string) => {
  return await callGeocodeApi(query);
});`,
      },
      {
        type: "heading",
        text: "Retries and a 401 circuit breaker",
      },
      {
        type: "paragraph",
        text:
          "Two failure modes showed up when running 200+ test files concurrently against a remote cache: occasional 1-second transient hiccups on cold Worker edges, and misconfigured CI runs where an expired or placeholder token sent hundreds of doomed HTTP requests in a row.",
      },
      {
        type: "paragraph",
        text:
          "Version `0.2.0` adds jittered exponential backoff retries for transient network errors and 5xx responses, paired with a per-token 401 circuit breaker. Once a given token gets a 401, subsequent calls in that process stop hammering the server and fall back immediately instead of multiplying latency across every test.",
      },
      {
        type: "heading",
        text: "Server side: 4 Redis sockets down to 1 pipelined socket",
      },
      {
        type: "paragraph",
        text:
          "Looking at the `rmmbr.net` Cloudflare Worker itself exposed another chunk of latency. Handling a single authenticated request was opening up to 4 separate TCP sockets to Redis: checking rate/quota state, incrementing usage, and reading or writing the cache key. On Workers, each new outbound TCP + TLS handshake adds real milliseconds and burns subrequest budget.",
      },
      {
        type: "paragraph",
        text:
          "The Redis client now pipelines commands over a single socket per request. In the same pass, we fixed an auth caching bug where a transient InstantDB lookup failure cached `null` as a valid negative result for the token, causing bursts of false 401s right after a hiccup. Token verification now runs on `createValueTtlCache`, which caches resolved values only (never `null` misses and never inflight promises that can leak across Cloudflare Worker request contexts).",
      },
      {
        type: "paragraph",
        text:
          "With L1 disk on the client and single-socket pipelining on the server, cold CI runs stay resilient under concurrency and warm CI runs barely hit the network at all.",
      },
    ],
  },
  {
    slug: "zero-paid-api-keys-in-ci",
    title: "Running 800 test files on every push with zero paid API keys",
    date: "2026-12-30",
    readingTime: "6 min read",
    tags: ["ci", "deno", "testing", "llm"],
    summary:
      "How three production Deno repos moved off nightly test schedules back to every push on main using RMMBR_TOKEN alone, incremental deno check, and parallel CI jobs.",
    blocks: [
      {
        type: "paragraph",
        text:
          "When a codebase calls LLMs, geocoders, and external databases inside its test suite, CI usually degrades in two stages. First the suite gets slow and expensive, so someone moves it to a nightly cron. Then regressions sit unnoticed for 24 hours and failures pile up until nobody trusts the nightly email.",
      },
      {
        type: "paragraph",
        text:
          "Across three production Deno repos (`prompt2bot`, `find-scene`, and `agent-fomo`, roughly 800 test files combined), we wanted every push to `main` and every pull request to run the full test suite again with zero paid API keys in CI. Only `RMMBR_TOKEN` is real; `OPENAI_API_KEY`, `GEMINI_API_KEY`, `KIMI_API_KEY`, and `POSTHOG_API_KEY` are all set to `ci-placeholder`.",
      },
      {
        type: "metrics",
        items: [
          {
            label: "Repos on push CI",
            value: "3 (~800 test files)",
            detail: "prompt2bot, find-scene, agent-fomo with zero paid keys",
          },
          {
            label: "agent-fomo 227 files",
            value: "188.8s -> 7.0s",
            detail: "Cold run vs warm run (~240ms pure cache overhead)",
          },
          {
            label: "Paid LLM spend in CI",
            value: "$0",
            detail: "Every paid provider key set to ci-placeholder",
          },
        ],
      },
      {
        type: "heading",
        text: "What silently breaks cached LLM tests",
      },
      {
        type: "paragraph",
        text:
          "Running the suites under `env -i` with only `RMMBR_TOKEN` and placeholder keys immediately exposed why previous caching attempts had random misses. Three patterns accounted for almost every failure:",
      },
      {
        type: "list",
        items: [
          "Wall-clock leaks inside cached inputs: a tool response or prompt builder embedding `Date.now()` or the current billing period date meant every cached LLM prompt missed at midnight. Normalizing volatile timestamps before hashing (or injecting a fixed clock in tests) made keys stable across days.",
          "Monolithic system prompt churn: in `prompt2bot`, editing copy inside one unrelated skill changed the entire system prompt string passed to every agent test, invalidating dozens of cached LLM turns at once. Isolating skill descriptions and keeping test inputs minimal stopped unrelated edits from busting the cache.",
          "Hidden live dependencies behind unit-looking tests: on `agent-fomo`, 28 test files failed when real MongoDB, InstantDB, Google Maps, and ScrapeCreators keys were stripped. Most were missing a single dependency injection wrapper (`injectInstantDb`, `injectExistingMongo`, `injectGeocodeInner`), plus a handful of time-bomb fixtures hardcoded to dates that had just crossed a 30-day TTL window.",
        ],
      },
      {
        type: "paragraph",
        text:
          "For true prompt-evaluation tests whose prompts had drifted since their last live run, we avoided spending CI credits by gating live LLM evals behind `RUN_LIVE_TESTS` and pairing them with deterministic `genJsonOverride` unit tests that still verify all surrounding control flow and parsing.",
      },
      {
        type: "heading",
        text: "Incremental deno check and parallel jobs",
      },
      {
        type: "paragraph",
        text:
          "Once warm test runs dropped to a few seconds, `deno check` became the slowest step in CI. Typechecking 600 to 1,100 TypeScript files from scratch on every push took 20 to 55 seconds, and running `check` and `test` serially inside one job meant tests waited for full typechecking before starting.",
      },
      {
        type: "paragraph",
        text:
          "We split CI into two parallel jobs (`check` and `test`) and added a small `scripts/checkIncremental.ts` entry point (`deno task check:ci`) to all three repos:",
      },
      {
        type: "list",
        items: [
          "`deno fmt --check` and `deno lint` always run across the full repo (both finish in roughly 1 to 2 seconds).",
          "For `deno check`, the script diffs against the push/PR base SHA, scans local relative imports, and expands changed `.ts`/`.tsx` files (including deleted files) to their direct importers.",
          "If 0 TypeScript files are affected (docs or workflow edits), `deno check` is skipped. Up to 50 affected files run as a targeted `deno check <subset>`. Above 50 files, or whenever `deno.json`, `deno.lock`, `--full`, or `workflow_dispatch` is triggered, it falls back to the full repo typecheck.",
          "In `agent-fomo`, the subset stays split into two buckets (Deno runtime `src/`/`scripts/`/`scraper-cron/` vs DOM `web/src/`) so browser DOM globals never leak into server typechecking.",
        ],
      },
      {
        type: "code",
        title: "Zero-paid-API CI verification command",
        language: "bash",
        code: `env -i PATH="$PATH" HOME="$HOME" \\
  RMMBR_TOKEN="$RMMBR_TOKEN" \\
  POSTHOG_API_KEY=ci-placeholder \\
  OPENAI_API_KEY=ci-placeholder \\
  GEMINI_API_KEY=ci-placeholder \\
  KIMI_API_KEY=ci-placeholder \\
  deno task test:cached --stats`,
      },
      {
        type: "heading",
        text: "Where things landed",
      },
      {
        type: "paragraph",
        text:
          "On `agent-fomo`, all 227 test files pass under `env -i` with `RMMBR_TOKEN` alone: 188.8s on a cold cache, 7.0s warm (~240ms of cache checks across all 227 files). `prompt2bot` and `find-scene` follow the exact same layout, with `check` and `test` running side by side from `t=0` and incremental `deno check` cutting typical typecheck runs down to a few seconds.",
      },
      {
        type: "paragraph",
        text:
          "Faster green checkmarks are nice, though the bigger change is workflow. When CI costs nothing per push and finishes in seconds instead of minutes, nobody skips tests locally and nobody waits for a nightly job to find out `main` broke.",
      },
    ],
  },
];

export const getBlogPostBySlug = (slug: string): BlogPost | undefined =>
  blogPosts.find((post) => post.slug === slug);
