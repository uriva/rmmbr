import { assert, assertEquals, assertNotEquals } from "@std/testing/asserts";
import { join } from "@std/path";
import {
  cacheSchemaVersion,
  computeEnvFingerprint,
  extractTopLevelSkeleton,
  hasValidSelfCoverage,
  parseCliArgs,
  parseDotenvText,
  parseShardSpec,
  parseV8CoverageEntries,
  readCacheEntry,
  type RemoteCacheClient,
  remoteKeyForTest,
  repoUrlPrefixFor,
  runCachedTests,
  type RunnerOptions,
  selectShard,
  type TestCacheConfig,
  type TestCacheEntry,
  writeRemoteCacheEntry,
} from "./mod.ts";

const baseOptions = (
  repoRoot: string,
  overrides: Partial<RunnerOptions> = {},
): RunnerOptions => ({
  repoRoot,
  cacheDir: join(repoRoot, ".test-cache/v1"),
  granularity: "two-tier",
  jobs: 1,
  shard: null,
  force: false,
  dryRun: false,
  stats: false,
  failFast: false,
  verbose: false,
  envFile: null,
  loadDefaultEnv: false,
  filter: null,
  rmmbrCacheEnabled: false,
  rmmbrCacheId: "unit-test-cache-v1",
  targets: [],
  ...overrides,
});

Deno.test("extractTopLevelSkeleton ignores function body edits but detects top-level edits", () => {
  const before = `
import { dep } from "./dep.ts";
export const CONFIG = { retries: 3 };
export const helper = (x: number): number => {
  return x + 1;
};
export function compute(y: string) {
  return y.trim();
}
`;
  const bodyOnlyEdit = `
import { dep } from "./dep.ts";
export const CONFIG = { retries: 3 };
export const helper = (x: number): number => {
  const extra = x * 2;
  return extra + 99;
};
export function compute(y: string) {
  return y.toUpperCase();
}
`;
  const topLevelEdit = `
import { dep } from "./dep.ts";
export const CONFIG = { retries: 5 };
export const helper = (x: number): number => {
  return x + 1;
};
export function compute(y: string) {
  return y.trim();
}
`;

  assertEquals(
    extractTopLevelSkeleton(before),
    extractTopLevelSkeleton(bodyOnlyEdit),
  );
  assertNotEquals(
    extractTopLevelSkeleton(before),
    extractTopLevelSkeleton(topLevelEdit),
  );
});

Deno.test("extractTopLevelSkeleton preserves IIFE side effects", () => {
  const a = `const boot = (() => { globalThis.x = 1; })();`;
  const b = `const boot = (() => { globalThis.x = 2; })();`;
  assertNotEquals(extractTopLevelSkeleton(a), extractTopLevelSkeleton(b));
});

Deno.test("parseV8CoverageEntries splits executed vs top-level-only files", () => {
  const repoRoot = "/tmp/fake-repo";
  const prefix = repoUrlPrefixFor(repoRoot);
  const summary = parseV8CoverageEntries(
    [
      {
        url: `${prefix}src/used.ts`,
        functions: [
          {
            functionName: "",
            ranges: [{ startOffset: 0, endOffset: 200, count: 1 }],
          },
          {
            functionName: "run",
            ranges: [{ startOffset: 20, endOffset: 80, count: 2 }],
          },
        ],
      },
      {
        url: `${prefix}src/topOnly.ts`,
        functions: [
          {
            functionName: "",
            ranges: [{ startOffset: 0, endOffset: 150, count: 1 }],
          },
          {
            functionName: "unusedFn",
            ranges: [{ startOffset: 30, endOffset: 90, count: 0 }],
          },
        ],
      },
      {
        url: "https://deno.land/std/assert.ts",
        functions: [
          {
            functionName: "",
            ranges: [{ startOffset: 0, endOffset: 50, count: 1 }],
          },
        ],
      },
    ],
    repoRoot,
  );

  assertEquals(summary.loadedFiles, ["src/topOnly.ts", "src/used.ts"]);
  assertEquals(summary.executedFiles, ["src/used.ts"]);
  assertEquals(summary.topLevelOnlyFiles, ["src/topOnly.ts"]);
});

Deno.test("computeEnvFingerprint tracks relevant keys and ignores noisy host vars", async () => {
  const a = await computeEnvFingerprint({
    MY_API_KEY: "secret-1",
    TERM: "xterm-256color",
    PWD: "/a",
  });
  const b = await computeEnvFingerprint({
    MY_API_KEY: "secret-1",
    TERM: "screen",
    PWD: "/b",
  });
  const c = await computeEnvFingerprint({
    MY_API_KEY: "secret-2",
    TERM: "xterm-256color",
  });
  assertEquals(a, b);
  assertNotEquals(a, c);

  const d = await computeEnvFingerprint(
    { CUSTOM_FLAG: "on" },
    ["CUSTOM_FLAG"],
  );
  const e = await computeEnvFingerprint(
    { CUSTOM_FLAG: "off" },
    ["CUSTOM_FLAG"],
  );
  assertNotEquals(d, e);
});

Deno.test("parseDotenvText, parseShardSpec, selectShard, and parseCliArgs", () => {
  assertEquals(
    parseDotenvText("# comment\nexport FOO=\"bar\"\nBAZ='qux'\nPLAIN=123\n"),
    { FOO: "bar", BAZ: "qux", PLAIN: "123" },
  );

  const shard = parseShardSpec("2/3");
  assertEquals(shard, { index: 2, total: 3 });
  assertEquals(selectShard(["a", "b", "c", "d", "e"], shard), ["b", "e"]);

  const parsed = parseCliArgs(
    [
      "--jobs=2",
      "--shard=1/2",
      "--dry-run",
      "--stats",
      "--no-rmmbr-cache",
      "--rmmbr-cache-id=custom-id",
      "src/foo.test.ts",
    ],
    "/tmp/repo",
    { cacheId: "default-id" },
  );
  assertEquals(parsed.kind, "run");
  if (parsed.kind === "run") {
    assertEquals(parsed.options.jobs, 2);
    assertEquals(parsed.options.shard, { index: 1, total: 2 });
    assertEquals(parsed.options.dryRun, true);
    assertEquals(parsed.options.stats, true);
    assertEquals(parsed.options.rmmbrCacheEnabled, false);
    assertEquals(parsed.options.rmmbrCacheId, "custom-id");
    assertEquals(parsed.options.targets, ["src/foo.test.ts"]);
  }

  assertEquals(hasValidSelfCoverage(["a.test.ts", "b.ts"], "a.test.ts"), true);
  assertEquals(hasValidSelfCoverage(["b.ts"], "a.test.ts"), false);
});

Deno.test("end-to-end two-tier caching: warm hit, uncalled body edit stays cached, top-level/called/fixture edits invalidate", async () => {
  const tmpRepo = await Deno.makeTempDir({ prefix: "rmmbr-tc-e2e-" });
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);

  try {
    await Deno.writeTextFile(join(tmpRepo, "deno.json"), "{}\n");
    await Deno.writeTextFile(join(tmpRepo, "fixture.txt"), "hello-v1");
    await Deno.writeTextFile(
      join(tmpRepo, "used.ts"),
      `export const add = (a: number, b: number) => a + b;\n`,
    );
    await Deno.writeTextFile(
      join(tmpRepo, "unusedFeature.ts"),
      `export const FEATURE_TAG = "v1";\nexport const expensiveOp = () => "op-v1";\n`,
    );
    await Deno.writeTextFile(
      join(tmpRepo, "router.ts"),
      `import { add } from "./used.ts";\nimport { expensiveOp } from "./unusedFeature.ts";\nexport const dispatch = (kind: string) => kind === "add" ? add(2, 3) : expensiveOp();\n`,
    );
    await Deno.writeTextFile(
      join(tmpRepo, "sample.test.ts"),
      `import { dispatch } from "./router.ts";
Deno.test("sample", async () => {
  const raw = await Deno.readTextFile(new URL("./fixture.txt", import.meta.url));
  if (dispatch("add") !== 5 || !raw.startsWith("hello")) {
    throw new Error("assertion failed");
  }
});
`,
    );

    const config: TestCacheConfig = { cacheId: "e2e-local-v1" };

    // 1. Cold run -> executes and populates cache
    const cold = await runCachedTests(config, baseOptions(tmpRepo), log);
    assertEquals(cold.exitCode, 0);
    assertEquals(cold.passed, 1);
    assertEquals(cold.hits, 0);

    const entry = await readCacheEntry(
      join(tmpRepo, ".test-cache/v1"),
      "sample.test.ts",
    );
    assert(entry !== null);
    assert("used.ts" in entry.fullDeps);
    assert("fixture.txt" in entry.fullDeps);
    assert("unusedFeature.ts" in entry.topLevelDeps);

    // 2. Warm no-op -> cache hit
    const warm = await runCachedTests(config, baseOptions(tmpRepo), log);
    assertEquals(warm.exitCode, 0);
    assertEquals(warm.localHits, 1);
    assertEquals(warm.passed, 0);

    // 3. Edit ONLY the uncalled function body in unusedFeature.ts -> STILL a hit!
    await Deno.writeTextFile(
      join(tmpRepo, "unusedFeature.ts"),
      `export const FEATURE_TAG = "v1";\nexport const expensiveOp = () => "op-v2-changed-body";\n`,
    );
    const afterUncalledBodyEdit = await runCachedTests(
      config,
      baseOptions(tmpRepo),
      log,
    );
    assertEquals(afterUncalledBodyEdit.localHits, 1);
    assertEquals(afterUncalledBodyEdit.passed, 0);

    // 4. Edit top-level constant in unusedFeature.ts -> INVALIDATES (top-level soundness)
    await Deno.writeTextFile(
      join(tmpRepo, "unusedFeature.ts"),
      `export const FEATURE_TAG = "v2-top-level";\nexport const expensiveOp = () => "op-v2-changed-body";\n`,
    );
    const afterTopLevelEdit = await runCachedTests(
      config,
      baseOptions(tmpRepo),
      log,
    );
    assertEquals(afterTopLevelEdit.localHits, 0);
    assertEquals(afterTopLevelEdit.passed, 1);

    // 5. Edit static new URL(...) fixture -> INVALIDATES
    await Deno.writeTextFile(join(tmpRepo, "fixture.txt"), "hello-v2");
    const afterFixtureEdit = await runCachedTests(
      config,
      baseOptions(tmpRepo),
      log,
    );
    assertEquals(afterFixtureEdit.localHits, 0);
    assertEquals(afterFixtureEdit.passed, 1);

    // 6. --filter disables cache hits and does not pollute cache
    const filtered = await runCachedTests(
      config,
      baseOptions(tmpRepo, { filter: "sample" }),
      log,
    );
    assertEquals(filtered.hits, 0);
    assertEquals(filtered.passed, 1);

    // 7. Failing test is NOT cached
    await Deno.writeTextFile(
      join(tmpRepo, "used.ts"),
      `export const add = (a: number, b: number) => a - b;\n`,
    );
    const fail1 = await runCachedTests(config, baseOptions(tmpRepo), log);
    assertEquals(fail1.exitCode, 1);
    assertEquals(fail1.failed, 1);
    const fail2 = await runCachedTests(config, baseOptions(tmpRepo), log);
    assertEquals(fail2.exitCode, 1);
    assertEquals(fail2.hits, 0);
    assertEquals(fail2.failed, 1);
  } finally {
    await Deno.remove(tmpRepo, { recursive: true }).catch(() => {});
  }
});

Deno.test("end-to-end symlinked repoRoot records valid self-coverage and hits on second run", async () => {
  const realRepo = await Deno.makeTempDir({ prefix: "rmmbr-tc-real-" });
  const linkParent = await Deno.makeTempDir({ prefix: "rmmbr-tc-link-" });
  const linkPath = join(linkParent, "repo-link");

  try {
    await Deno.writeTextFile(join(realRepo, "deno.json"), "{}\n");
    await Deno.writeTextFile(
      join(realRepo, "ok.test.ts"),
      `Deno.test("symlink ok", () => {});\n`,
    );
    await Deno.symlink(realRepo, linkPath);

    const config: TestCacheConfig = { cacheId: "symlink-test-v1" };
    const r1 = await runCachedTests(config, baseOptions(linkPath), () => {});
    assertEquals(r1.exitCode, 0);
    assertEquals(r1.passed, 1);

    const r2 = await runCachedTests(config, baseOptions(linkPath), () => {});
    assertEquals(r2.exitCode, 0);
    assertEquals(r2.localHits, 1);
  } finally {
    await Deno.remove(realRepo, { recursive: true }).catch(() => {});
    await Deno.remove(linkParent, { recursive: true }).catch(() => {});
  }
});

Deno.test("remote cache backend: batched mget hit + local backfill, stale rejection, >250KB skip, graceful error fallback", async () => {
  const tmpRepo = await Deno.makeTempDir({ prefix: "rmmbr-tc-remote-" });
  const kvStore = new Map<string, unknown>();
  let mgetCalls = 0;
  let setCalls = 0;

  const mockRemote: RemoteCacheClient = {
    mget: (keys: string[]) => {
      mgetCalls += 1;
      return Promise.resolve(keys.map((k) => kvStore.get(k) ?? null));
    },
    set: (key: string, value: unknown) => {
      setCalls += 1;
      kvStore.set(key, value);
      return Promise.resolve();
    },
  };

  try {
    await Deno.writeTextFile(join(tmpRepo, "deno.json"), "{}\n");
    await Deno.writeTextFile(
      join(tmpRepo, "lib.ts"),
      `export const val = () => 42;\n`,
    );
    await Deno.writeTextFile(
      join(tmpRepo, "a.test.ts"),
      `import { val } from "./lib.ts";\nDeno.test("a", () => { if (val() !== 42) throw new Error("bad"); });\n`,
    );

    const config: TestCacheConfig = {
      cacheId: "remote-e2e-v1",
      remoteClient: mockRemote,
    };

    // 1. Cold run populates both local and remote KV
    const cacheDir1 = join(tmpRepo, ".cache-machine-1");
    const run1 = await runCachedTests(
      config,
      baseOptions(tmpRepo, { cacheDir: cacheDir1, rmmbrCacheEnabled: true }),
      () => {},
    );
    assertEquals(run1.exitCode, 0);
    assertEquals(run1.passed, 1);
    assertEquals(setCalls, 1);
    assertEquals(kvStore.size, 1);

    // 2. Fresh machine (empty local cacheDir2) gets remote hit via batched mget and backfills local
    const cacheDir2 = join(tmpRepo, ".cache-machine-2");
    const run2 = await runCachedTests(
      config,
      baseOptions(tmpRepo, { cacheDir: cacheDir2, rmmbrCacheEnabled: true }),
      () => {},
    );
    assertEquals(run2.exitCode, 0);
    assertEquals(run2.remoteHits, 1);
    assertEquals(run2.localHits, 0);
    assertEquals(run2.passed, 0);
    assert(mgetCalls >= 1);

    // Confirm local backfill worked (now local hit with 0 remote calls)
    const mgetBeforeLocal = mgetCalls;
    const run3 = await runCachedTests(
      config,
      baseOptions(tmpRepo, { cacheDir: cacheDir2, rmmbrCacheEnabled: true }),
      () => {},
    );
    assertEquals(run3.localHits, 1);
    assertEquals(run3.remoteHits, 0);
    assertEquals(mgetCalls, mgetBeforeLocal);

    // 3. Edit lib.ts -> stale remote entry in kvStore is rejected on a fresh machine
    await Deno.writeTextFile(
      join(tmpRepo, "lib.ts"),
      `export const val = () => 43 - 1;\n`,
    );
    const cacheDir3 = join(tmpRepo, ".cache-machine-3");
    const run4 = await runCachedTests(
      config,
      baseOptions(tmpRepo, { cacheDir: cacheDir3, rmmbrCacheEnabled: true }),
      () => {},
    );
    assertEquals(run4.exitCode, 0);
    assertEquals(run4.remoteHits, 0);
    assertEquals(run4.passed, 1);

    // 4. Oversized entry (>250 KB) is skipped cleanly
    const hugeDeps: Record<string, string> = {};
    for (let i = 0; i < 4000; i += 1) {
      hugeDeps[`src/generated/file_${i}_with_long_name_for_size.ts`] = "a"
        .repeat(64);
    }
    const oversizedEntry: TestCacheEntry = {
      schemaVersion: cacheSchemaVersion,
      testFile: "huge.test.ts",
      granularity: "two-tier",
      runtimeFingerprint: "1234567890abcdef",
      envFingerprint: "fedcba0987654321",
      globalConfigDigest: "00",
      fullDeps: hugeDeps,
      topLevelDeps: {},
      globDeps: {},
      externalDeps: {},
      alwaysRun: false,
      durationMs: 10,
      passedAt: new Date().toISOString(),
      stats: {
        v8LoadedFiles: 4000,
        v8ExecutedFiles: 4000,
        v8TopLevelOnlyFiles: 0,
        staticFixtureFiles: 0,
      },
    };
    const setBeforeSkip = setCalls;
    const writeStatus = await writeRemoteCacheEntry({
      remoteClient: mockRemote,
      entry: oversizedEntry,
    });
    assertEquals(writeStatus, "skipped-too-large");
    assertEquals(setCalls, setBeforeSkip);

    // Verify remoteKeyForTest format
    assertEquals(
      remoteKeyForTest({
        granularity: "two-tier",
        runtimeFingerprint: "1234567890abcdef",
        envFingerprint: "fedcba0987654321",
        testFile: "a.test.ts",
      }),
      "v1:two-tier:1234567890ab:fedcba098765:a.test.ts",
    );

    // 5. Failing remote client (e.g. 401/503) gracefully falls back to local execution
    const failingRemote: RemoteCacheClient = {
      mget: () => Promise.reject(new Error("HTTP 401 Unauthorized")),
      set: () => Promise.reject(new Error("HTTP 503 Service Unavailable")),
    };
    const cacheDir4 = join(tmpRepo, ".cache-machine-4");
    const run5 = await runCachedTests(
      { cacheId: "remote-e2e-v1", remoteClient: failingRemote },
      baseOptions(tmpRepo, { cacheDir: cacheDir4, rmmbrCacheEnabled: true }),
      () => {},
    );
    assertEquals(run5.exitCode, 0);
    assertEquals(run5.passed, 1);
  } finally {
    await Deno.remove(tmpRepo, { recursive: true }).catch(() => {});
  }
});
