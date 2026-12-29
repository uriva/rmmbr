import { join, relative, resolve } from "@std/path";
import {
  cacheSchemaVersion,
  createRmmbrRemoteClient,
  defaultRmmbrUrl,
  drainPendingWrites,
  prefetchRemoteCacheEntries,
  verifyCacheEntry,
  verifyParsedCacheEntry,
  writeCacheEntry,
  writeRemoteCacheEntry,
} from "./cacheStore.ts";
import {
  computeEnvFingerprint,
  computeRuntimeFingerprint,
  createHashContext,
  type HashContext,
  loadEffectiveEnv,
} from "./hashing.ts";
import { collectStaticFileDeps } from "./staticDeps.ts";
import type {
  CacheGranularity,
  RemoteCacheClient,
  RunnerOptions,
  ShardSpec,
  TestCacheConfig,
  TestCacheEntry,
  TestExecutionResult,
  TopLevelDepHashes,
} from "./types.ts";
import { collectV8CoverageFromDir } from "./v8Coverage.ts";

const defaultExcludeDirs = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".worktrees",
  ".wrangler",
  ".vite",
  ".test-cache",
  ".rmmbr",
]);

const normalizeRel = (p: string): string => p.replaceAll("\\", "/");

const isDenoTestFileName = (name: string): boolean =>
  /(?:\.test|_test)\.(?:ts|tsx|js|mjs)$/.test(name);

const isExcludedTestFile = (
  relPath: string,
  config: Pick<TestCacheConfig, "excludePathPrefixes" | "excludeTestSuffixes">,
): boolean => {
  if (
    config.excludePathPrefixes?.some((prefix) => relPath.startsWith(prefix))
  ) {
    return true;
  }
  if (config.excludeTestSuffixes?.some((suffix) => relPath.endsWith(suffix))) {
    return true;
  }
  return false;
};

const walkTestFiles = async (
  repoRoot: string,
  absDir: string,
  excludeDirs: ReadonlySet<string>,
  config: Pick<TestCacheConfig, "excludePathPrefixes" | "excludeTestSuffixes">,
): Promise<string[]> => {
  const entries: Deno.DirEntry[] = [];
  try {
    for await (const entry of Deno.readDir(absDir)) {
      entries.push(entry);
    }
  } catch {
    return [];
  }

  const nested = await Promise.all(
    entries.map(async (entry) => {
      if (excludeDirs.has(entry.name)) return [];
      const absChild = join(absDir, entry.name);
      if (entry.isDirectory) {
        return await walkTestFiles(repoRoot, absChild, excludeDirs, config);
      }
      if (!entry.isFile || !isDenoTestFileName(entry.name)) return [];
      const rel = normalizeRel(relative(repoRoot, absChild));
      if (isExcludedTestFile(rel, config)) return [];
      return [rel];
    }),
  );

  return nested.flat();
};

export const discoverTestFiles = async (
  repoRoot: string,
  targets: ReadonlyArray<string>,
  config: Pick<
    TestCacheConfig,
    "excludeDirs" | "excludePathPrefixes" | "excludeTestSuffixes"
  > = {},
): Promise<string[]> => {
  const excludeDirs = new Set([
    ...defaultExcludeDirs,
    ...(config.excludeDirs ?? []),
  ]);
  const roots = targets.length > 0 ? targets : ["."];
  const found = new Set<string>();

  for (const target of roots) {
    const absTarget = resolve(repoRoot, target);
    const info = await Deno.stat(absTarget);
    if (info.isFile) {
      const rel = normalizeRel(relative(repoRoot, absTarget));
      if (rel.startsWith("..")) {
        throw new Error(`Target outside repository: ${target}`);
      }
      found.add(rel);
    } else if (info.isDirectory) {
      const files = await walkTestFiles(
        repoRoot,
        absTarget,
        excludeDirs,
        config,
      );
      for (const f of files) found.add(f);
    }
  }

  return Array.from(found).sort();
};

export const parseShardSpec = (raw: string): ShardSpec => {
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid --shard value "${raw}". Expected K/N (e.g. 1/4).`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (total < 1 || index < 1 || index > total) {
    throw new Error(
      `Invalid --shard range "${raw}". Expected 1 <= K <= N.`,
    );
  }
  return { index, total };
};

export const selectShard = (
  testFiles: ReadonlyArray<string>,
  shard: ShardSpec | null,
): string[] => {
  if (!shard) return [...testFiles];
  return testFiles.filter((_, idx) => (idx % shard.total) + 1 === shard.index);
};

export const hasValidSelfCoverage = (
  loadedFiles: ReadonlyArray<string>,
  testFile: string,
): boolean => loadedFiles.includes(testFile);

export const usageText = (cacheId: string, defaultCacheDir: string): string =>
  `
Usage: runCachedTests [options] [test-files-or-dirs...]

Options:
  --cache-dir=<dir>         Local cache directory (default: ${defaultCacheDir})
  --granularity=<mode>      "two-tier" (default) or "file"
  --jobs=<N>, -j <N>        Max parallel test processes (default: 4)
  --parallel=<N>            Alias for --jobs=<N>
  --shard=<K/N>             Run 1-indexed shard K of N
  --force                   Ignore cache hits and re-run all selected tests
  --dry-run                 Report cache hits/misses without executing tests
  --stats                   Print per-file timing and V8 coverage stats
  --fail-fast               Stop scheduling remaining tests after first failure
  --verbose, -v             Print stdout/stderr for passing tests too
  --env-file=<path>         Load env vars from file (default: .env if present)
  --no-env                  Do not auto-load .env
  --filter=<pattern>        Forward --filter to deno test (disables cache)
  --no-rmmbr-cache          Disable remote rmmbr KV cache (local only)
  --rmmbr-cache-id=<id>     Override remote rmmbr cacheId (default: ${cacheId})
  --help, -h                Show this help text
`.trim();

export type ParsedCliResult =
  | { kind: "help"; text: string }
  | { kind: "run"; options: RunnerOptions };

export const parseCliArgs = (
  args: ReadonlyArray<string>,
  repoRoot: string,
  config: Pick<TestCacheConfig, "cacheId" | "defaultCacheDir">,
): ParsedCliResult => {
  const defaultCacheRel = config.defaultCacheDir ?? ".test-cache/v1";
  let cacheDir = resolve(repoRoot, defaultCacheRel);
  let granularity: CacheGranularity = "two-tier";
  let jobs = 4;
  let shard: ShardSpec | null = null;
  let force = false;
  let dryRun = false;
  let stats = false;
  let failFast = false;
  let verbose = false;
  let envFile: string | null = null;
  let loadDefaultEnv = true;
  let filter: string | null = null;
  let rmmbrCacheEnabled = true;
  let rmmbrCacheId = config.cacheId;
  const targets: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      return { kind: "help", text: usageText(config.cacheId, defaultCacheRel) };
    }
    if (arg === "--force") {
      force = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--stats") {
      stats = true;
    } else if (arg === "--fail-fast") {
      failFast = true;
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
    } else if (arg === "--no-env") {
      loadDefaultEnv = false;
    } else if (arg === "--no-rmmbr-cache") {
      rmmbrCacheEnabled = false;
    } else if (arg.startsWith("--cache-dir=")) {
      cacheDir = resolve(repoRoot, arg.slice("--cache-dir=".length));
    } else if (arg === "--cache-dir") {
      const next = args[++i];
      if (!next) throw new Error("--cache-dir requires a value");
      cacheDir = resolve(repoRoot, next);
    } else if (arg.startsWith("--granularity=")) {
      const val = arg.slice("--granularity=".length);
      if (val !== "two-tier" && val !== "file") {
        throw new Error(
          `Invalid --granularity "${val}". Expected "two-tier" or "file".`,
        );
      }
      granularity = val;
    } else if (
      arg.startsWith("--jobs=") ||
      arg.startsWith("--parallel=")
    ) {
      const raw = arg.split("=")[1] ?? "";
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid jobs count "${raw}"`);
      }
      jobs = parsed;
    } else if (arg === "-j" || arg === "--jobs" || arg === "--parallel") {
      const next = args[++i];
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid jobs count "${next ?? ""}"`);
      }
      jobs = parsed;
    } else if (arg.startsWith("--shard=")) {
      shard = parseShardSpec(arg.slice("--shard=".length));
    } else if (arg === "--shard") {
      const next = args[++i];
      if (!next) throw new Error("--shard requires a value");
      shard = parseShardSpec(next);
    } else if (arg.startsWith("--env-file=")) {
      envFile = arg.slice("--env-file=".length);
    } else if (arg === "--env-file") {
      const next = args[++i];
      if (!next) throw new Error("--env-file requires a value");
      envFile = next;
    } else if (arg.startsWith("--filter=")) {
      filter = arg.slice("--filter=".length);
    } else if (arg === "--filter") {
      const next = args[++i];
      if (!next) throw new Error("--filter requires a value");
      filter = next;
    } else if (arg.startsWith("--rmmbr-cache-id=")) {
      rmmbrCacheId = arg.slice("--rmmbr-cache-id=".length);
    } else if (arg === "--rmmbr-cache-id") {
      const next = args[++i];
      if (!next) throw new Error("--rmmbr-cache-id requires a value");
      rmmbrCacheId = next;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      targets.push(arg);
    }
  }

  return {
    kind: "run",
    options: {
      repoRoot,
      cacheDir,
      granularity,
      jobs,
      shard,
      force,
      dryRun,
      stats,
      failFast,
      verbose,
      envFile,
      loadDefaultEnv,
      filter,
      rmmbrCacheEnabled,
      rmmbrCacheId,
      targets,
    },
  };
};

const runSingleTest = async (params: {
  testFile: string;
  missReason: string;
  repoRoot: string;
  options: RunnerOptions;
  config: TestCacheConfig;
  effectiveEnv: Readonly<Record<string, string>>;
  runtimeFingerprint: string;
  envFingerprint: string;
  hashCtx: HashContext;
  remoteClient: RemoteCacheClient | null;
  pendingRemoteWrites: Promise<unknown>[];
  log: (line: string) => void;
}): Promise<TestExecutionResult> => {
  const { testFile, repoRoot, options, config } = params;
  const collectCoverage = options.filter === null;
  const covDir = collectCoverage
    ? await Deno.makeTempDir({ prefix: "rmmbr-test-cov-" })
    : null;

  const baseArgs = config.denoTestArgs ?? ["--no-check", "-A"];
  const cmdArgs = ["test", ...baseArgs];
  if (covDir) {
    cmdArgs.push(`--coverage=${covDir}`, "--coverage-raw-data-only");
  }
  if (options.filter !== null) {
    cmdArgs.push("--filter", options.filter);
  }
  cmdArgs.push(testFile);

  const startedAt = performance.now();
  let code = 1;
  let stdout = "";
  let stderr = "";

  try {
    const cmd = new Deno.Command(Deno.execPath(), {
      args: cmdArgs,
      cwd: repoRoot,
      env: { ...params.effectiveEnv },
      stdout: "piped",
      stderr: "piped",
    });
    const output = await cmd.output();
    code = output.code;
    stdout = new TextDecoder().decode(output.stdout);
    stderr = new TextDecoder().decode(output.stderr);
  } finally {
    // Cleanup covDir below after parsing
  }

  const durationMs = Math.round(performance.now() - startedAt);
  let loadedFiles = 0;
  let executedFiles = 0;
  let topLevelOnlyFiles = 0;

  try {
    if (code === 0 && covDir) {
      const cov = await collectV8CoverageFromDir(covDir, repoRoot);
      loadedFiles = cov.loadedFiles.length;
      executedFiles = cov.executedFiles.length;
      topLevelOnlyFiles = cov.topLevelOnlyFiles.length;

      if (hasValidSelfCoverage(cov.loadedFiles, testFile)) {
        const staticDeps = await collectStaticFileDeps(
          repoRoot,
          cov.loadedFiles,
          config.extractExtraStaticDeps,
        );

        const dynamic = config.resolveDynamicPolicies
          ? config.resolveDynamicPolicies({
            testFile,
            loadedFiles: cov.loadedFiles,
            executedFiles: cov.executedFiles,
            effectiveEnv: params.effectiveEnv,
          })
          : {};

        const globPolicyIds = new Set<string>([
          ...(config.testGlobPolicies?.[testFile] ?? []),
          ...staticDeps.globPolicyIds,
          ...(dynamic.globPolicyIds ?? []),
        ]);
        const externalPathSet = new Set<string>([
          ...(config.testExternalPaths?.[testFile] ?? []),
          ...staticDeps.externalPaths,
          ...(dynamic.externalPaths ?? []),
        ]);
        const alwaysRun = Boolean(dynamic.alwaysRun);

        const fullDepSet = new Set<string>([
          testFile,
          ...staticDeps.repoFiles,
          ...(options.granularity === "file"
            ? cov.loadedFiles
            : cov.executedFiles),
        ]);

        const topLevelSet = new Set<string>(
          options.granularity === "two-tier"
            ? cov.topLevelOnlyFiles.filter((f) => !fullDepSet.has(f))
            : [],
        );

        const fullDeps: Record<string, string> = {};
        await Promise.all(
          Array.from(fullDepSet)
            .sort()
            .map(async (relPath) => {
              const digest = await params.hashCtx.fullFileHash(relPath);
              if (digest !== null) fullDeps[relPath] = digest;
            }),
        );

        const topLevelDeps: Record<string, TopLevelDepHashes> = {};
        await Promise.all(
          Array.from(topLevelSet)
            .sort()
            .map(async (relPath) => {
              const [full, skeleton] = await Promise.all([
                params.hashCtx.fullFileHash(relPath),
                params.hashCtx.topLevelFileHash(relPath),
              ]);
              if (full !== null && skeleton !== null) {
                topLevelDeps[relPath] = { full, skeleton };
              }
            }),
        );

        const globDeps: Record<string, string> = {};
        await Promise.all(
          Array.from(globPolicyIds)
            .sort()
            .map(async (policyId) => {
              const digest = await params.hashCtx.globDigest(policyId);
              if (digest !== null) globDeps[policyId] = digest;
            }),
        );

        const externalDeps: Record<string, string> = {};
        await Promise.all(
          Array.from(externalPathSet)
            .sort()
            .map(async (absPath) => {
              externalDeps[absPath] = await params.hashCtx.externalPathDigest(
                absPath,
              );
            }),
        );

        const entry: TestCacheEntry = {
          schemaVersion: cacheSchemaVersion,
          testFile,
          granularity: options.granularity,
          runtimeFingerprint: params.runtimeFingerprint,
          envFingerprint: params.envFingerprint,
          globalConfigDigest: await params.hashCtx.globalConfigDigest(),
          fullDeps,
          topLevelDeps,
          globDeps,
          externalDeps,
          alwaysRun,
          durationMs,
          passedAt: new Date().toISOString(),
          stats: {
            v8LoadedFiles: cov.loadedFiles.length,
            v8ExecutedFiles: cov.executedFiles.length,
            v8TopLevelOnlyFiles: cov.topLevelOnlyFiles.length,
            staticFixtureFiles: staticDeps.repoFiles.length,
          },
        };

        await writeCacheEntry(options.cacheDir, entry);

        if (params.remoteClient && !alwaysRun) {
          params.pendingRemoteWrites.push(
            writeRemoteCacheEntry({
              remoteClient: params.remoteClient,
              entry,
              log: params.log,
            }),
          );
        }
      }
    }
  } finally {
    if (covDir) {
      await Deno.remove(covDir, { recursive: true }).catch(() => {});
    }
  }

  return {
    testFile,
    status: code === 0 ? "pass" : "fail",
    durationMs,
    savedMs: 0,
    reason: params.missReason,
    loadedFiles,
    executedFiles,
    topLevelOnlyFiles,
    stdout,
    stderr,
  };
};

export type RunCachedTestsSummary = {
  exitCode: number;
  total: number;
  hits: number;
  localHits: number;
  remoteHits: number;
  passed: number;
  failed: number;
  dryMisses: number;
  wallMs: number;
  savedMs: number;
  results: TestExecutionResult[];
};

const resolveRemoteClient = (
  config: TestCacheConfig,
  options: RunnerOptions,
  effectiveEnv: Readonly<Record<string, string>>,
): RemoteCacheClient | null => {
  if (!options.rmmbrCacheEnabled || options.filter !== null) return null;
  if (config.remoteClient !== undefined) return config.remoteClient;
  const token = effectiveEnv.RMMBR_TOKEN?.trim();
  if (!token) return null;
  return createRmmbrRemoteClient({
    url: config.rmmbrUrl ?? defaultRmmbrUrl,
    token,
    cacheId: options.rmmbrCacheId,
  });
};

export const runCachedTests = async (
  config: TestCacheConfig,
  rawOptions: RunnerOptions,
  log: (line: string) => void = console.log,
): Promise<RunCachedTestsSummary> => {
  const startedAt = performance.now();
  const repoRoot = await Deno.realPath(rawOptions.repoRoot).catch(
    () => rawOptions.repoRoot,
  );
  const options: RunnerOptions = { ...rawOptions, repoRoot };

  const allTests = await discoverTestFiles(repoRoot, options.targets, config);
  const selectedTests = selectShard(allTests, options.shard);

  const effectiveEnv = await loadEffectiveEnv(
    repoRoot,
    options.envFile,
    options.loadDefaultEnv,
  );

  const [runtimeFingerprint, envFingerprint] = await Promise.all([
    computeRuntimeFingerprint(),
    computeEnvFingerprint(
      effectiveEnv,
      config.trackedEnvKeys,
      config.trackedEnvSuffixes,
    ),
  ]);

  const hashCtx = createHashContext(
    repoRoot,
    config.globPolicies ?? {},
    config.globalConfigFiles ?? [],
  );

  const remoteClient = resolveRemoteClient(config, options, effectiveEnv);

  const resultsByFile = new Map<string, TestExecutionResult>();
  const localMisses: Array<{ testFile: string; reason: string }> = [];

  // Phase 1a: Local cache verification
  if (options.force || options.filter !== null) {
    const reason = options.filter !== null ? "filtered" : "forced";
    for (const testFile of selectedTests) {
      localMisses.push({ testFile, reason });
    }
  } else {
    const localChecks = await Promise.all(
      selectedTests.map(async (testFile) => ({
        testFile,
        check: await verifyCacheEntry({
          cacheDir: options.cacheDir,
          testFile,
          granularity: options.granularity,
          runtimeFingerprint,
          envFingerprint,
          hashCtx,
        }),
      })),
    );
    for (const { testFile, check } of localChecks) {
      if (check.status === "hit") {
        resultsByFile.set(testFile, {
          testFile,
          status: "hit",
          cacheSource: "local",
          durationMs: 0,
          savedMs: check.entry.durationMs,
          reason: "local-hit",
          loadedFiles: check.entry.stats.v8LoadedFiles,
          executedFiles: check.entry.stats.v8ExecutedFiles,
          topLevelOnlyFiles: check.entry.stats.v8TopLevelOnlyFiles,
          stdout: "",
          stderr: "",
        });
      } else {
        localMisses.push({ testFile, reason: check.reason });
      }
    }
  }

  // Phase 1b: Remote rmmbr KV batch prefetch for local misses
  const toRun: Array<{ testFile: string; reason: string }> = [];
  if (
    remoteClient &&
    !options.force &&
    options.filter === null &&
    localMisses.length > 0
  ) {
    const prefetched = await prefetchRemoteCacheEntries({
      remoteClient,
      testFiles: localMisses.map((m) => m.testFile),
      granularity: options.granularity,
      runtimeFingerprint,
      envFingerprint,
      log,
    });

    const remoteChecks = await Promise.all(
      localMisses.map(async ({ testFile, reason }) => {
        const candidate = prefetched.get(testFile);
        if (!candidate) return { testFile, reason, hit: null };
        const check = await verifyParsedCacheEntry({
          entry: candidate,
          expectedTestFile: testFile,
          granularity: options.granularity,
          runtimeFingerprint,
          envFingerprint,
          hashCtx,
          source: "remote",
        });
        if (check.status === "hit") {
          return { testFile, reason, hit: check.entry };
        }
        return { testFile, reason: `remote:${check.reason}`, hit: null };
      }),
    );

    const backfillPromises: Promise<void>[] = [];
    for (const item of remoteChecks) {
      if (item.hit) {
        resultsByFile.set(item.testFile, {
          testFile: item.testFile,
          status: "hit",
          cacheSource: "remote",
          durationMs: 0,
          savedMs: item.hit.durationMs,
          reason: "rmmbr-hit",
          loadedFiles: item.hit.stats.v8LoadedFiles,
          executedFiles: item.hit.stats.v8ExecutedFiles,
          topLevelOnlyFiles: item.hit.stats.v8TopLevelOnlyFiles,
          stdout: "",
          stderr: "",
        });
        if (!options.dryRun) {
          backfillPromises.push(
            writeCacheEntry(options.cacheDir, item.hit).catch(() => {}),
          );
        }
      } else {
        toRun.push({ testFile: item.testFile, reason: item.reason });
      }
    }
    await Promise.all(backfillPromises);
  } else {
    toRun.push(...localMisses);
  }

  // Phase 2: Execute remaining misses with bounded concurrency
  const pendingRemoteWrites: Promise<unknown>[] = [];

  if (options.dryRun) {
    for (const { testFile, reason } of toRun) {
      resultsByFile.set(testFile, {
        testFile,
        status: "dry-miss",
        durationMs: 0,
        savedMs: 0,
        reason,
        loadedFiles: 0,
        executedFiles: 0,
        topLevelOnlyFiles: 0,
        stdout: "",
        stderr: "",
      });
    }
  } else if (toRun.length > 0) {
    let nextIdx = 0;
    let stopRequested = false;

    const worker = async () => {
      while (true) {
        if (stopRequested) return;
        const idx = nextIdx++;
        if (idx >= toRun.length) return;
        const item = toRun[idx];
        const res = await runSingleTest({
          testFile: item.testFile,
          missReason: item.reason,
          repoRoot,
          options,
          config,
          effectiveEnv,
          runtimeFingerprint,
          envFingerprint,
          hashCtx,
          remoteClient,
          pendingRemoteWrites,
          log,
        });
        resultsByFile.set(item.testFile, res);
        if (res.status === "fail") {
          log(
            `FAIL ${res.testFile} (${res.durationMs}ms, reason=${res.reason})`,
          );
          if (res.stdout.trim()) log(res.stdout.trimEnd());
          if (res.stderr.trim()) log(res.stderr.trimEnd());
          if (options.failFast) stopRequested = true;
        } else if (options.verbose || options.stats) {
          log(
            `PASS ${res.testFile} (${res.durationMs}ms, reason=${res.reason}, loaded=${res.loadedFiles}, exec=${res.executedFiles}, topOnly=${res.topLevelOnlyFiles})`,
          );
          if (options.verbose && res.stdout.trim()) log(res.stdout.trimEnd());
        }
      }
    };

    const workerCount = Math.min(options.jobs, toRun.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  await drainPendingWrites(pendingRemoteWrites);

  const results = selectedTests
    .map((f) => resultsByFile.get(f))
    .filter((r): r is TestExecutionResult => r !== undefined);

  const localHits = results.filter(
    (r) => r.status === "hit" && r.cacheSource === "local",
  ).length;
  const remoteHits = results.filter(
    (r) => r.status === "hit" && r.cacheSource === "remote",
  ).length;
  const hits = localHits + remoteHits;
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const dryMisses = results.filter((r) => r.status === "dry-miss").length;
  const savedMs = results.reduce((acc, r) => acc + r.savedMs, 0);
  const wallMs = Math.round(performance.now() - startedAt);

  if (options.stats) {
    for (const r of results) {
      if (r.status === "hit") {
        log(
          `HIT  ${r.testFile} (${r.cacheSource}, saved=${r.savedMs}ms, loaded=${r.loadedFiles}, exec=${r.executedFiles}, topOnly=${r.topLevelOnlyFiles})`,
        );
      } else if (r.status === "dry-miss") {
        log(`MISS ${r.testFile} (reason=${r.reason})`);
      }
    }
  }

  log(
    `[test-cache] total=${results.length} hits=${hits} (local=${localHits}, remote=${remoteHits}) passed=${passed} failed=${failed}${
      dryMisses > 0 ? ` dry-misses=${dryMisses}` : ""
    } saved=${(savedMs / 1000).toFixed(2)}s wall=${
      (wallMs / 1000).toFixed(2)
    }s`,
  );

  return {
    exitCode: failed > 0 ? 1 : 0,
    total: results.length,
    hits,
    localHits,
    remoteHits,
    passed,
    failed,
    dryMisses,
    wallMs,
    savedMs,
    results,
  };
};

export const runCachedTestsCli = async (
  config: TestCacheConfig,
  args: ReadonlyArray<string> = Deno.args,
  repoRoot: string = Deno.cwd(),
): Promise<never> => {
  const parsed = parseCliArgs(args, repoRoot, config);
  if (parsed.kind === "help") {
    console.log(parsed.text);
    Deno.exit(0);
  }
  const summary = await runCachedTests(config, parsed.options);
  Deno.exit(summary.exitCode);
};
