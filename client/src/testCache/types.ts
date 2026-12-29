export type CacheGranularity = "two-tier" | "file";

export type GlobExcludeTestMode = "none" | "all" | "dot-only";

export type GlobPolicy = {
  id: string;
  roots: ReadonlyArray<string>;
  extensions: ReadonlyArray<string>;
  excludeTestMode: GlobExcludeTestMode;
  includeRootFiles: boolean;
};

export type V8FileCoverageSummary = {
  loadedFiles: string[];
  executedFiles: string[];
  topLevelOnlyFiles: string[];
  totalCoverageJsonFiles: number;
};

export type StaticFileDeps = {
  repoFiles: string[];
  globPolicyIds: string[];
  externalPaths: string[];
};

export type TopLevelDepHashes = {
  full: string;
  skeleton: string;
};

export type TestCacheEntry = {
  schemaVersion: number;
  testFile: string;
  granularity: CacheGranularity;
  runtimeFingerprint: string;
  envFingerprint: string;
  globalConfigDigest: string;
  fullDeps: Record<string, string>;
  topLevelDeps: Record<string, TopLevelDepHashes>;
  globDeps: Record<string, string>;
  externalDeps: Record<string, string>;
  alwaysRun: boolean;
  durationMs: number;
  passedAt: string;
  stats: {
    v8LoadedFiles: number;
    v8ExecutedFiles: number;
    v8TopLevelOnlyFiles: number;
    staticFixtureFiles: number;
  };
};

export type CacheCheckResult =
  | { status: "hit"; entry: TestCacheEntry; source: "local" | "remote" }
  | { status: "miss"; reason: string };

export type TestExecutionResult = {
  testFile: string;
  status: "hit" | "pass" | "fail" | "dry-miss";
  cacheSource?: "local" | "remote";
  durationMs: number;
  savedMs: number;
  reason: string;
  loadedFiles: number;
  executedFiles: number;
  topLevelOnlyFiles: number;
  stdout: string;
  stderr: string;
};

export type ShardSpec = {
  index: number;
  total: number;
};

export type RemoteCacheClient = {
  mget: (keys: string[]) => Promise<unknown[]>;
  set: (key: string, value: unknown) => Promise<void>;
};

export type DynamicPolicyResolver = (params: {
  testFile: string;
  loadedFiles: ReadonlyArray<string>;
  executedFiles: ReadonlyArray<string>;
  effectiveEnv: Readonly<Record<string, string>>;
}) => {
  globPolicyIds?: ReadonlyArray<string>;
  externalPaths?: ReadonlyArray<string>;
  alwaysRun?: boolean;
};

export type ExtraStaticDepsExtractor = (params: {
  repoRoot: string;
  sourceRelPath: string;
  sourceText: string;
}) => Promise<Partial<StaticFileDeps>>;

export type TestCacheConfig = {
  /** Default rmmbr remote KV cacheId (e.g. "my-repo-test-cache-v1"). */
  cacheId: string;
  /** Remote rmmbr server URL (default: "https://rmmbr.net"). */
  rmmbrUrl?: string;
  /** Default local cache dir relative to repoRoot (default: ".test-cache/v1"). */
  defaultCacheDir?: string;
  /** Extra directory names to exclude during test discovery. */
  excludeDirs?: ReadonlyArray<string>;
  /** Path prefixes to exclude during test discovery (e.g. ["web/tests/"]). */
  excludePathPrefixes?: ReadonlyArray<string>;
  /** Test filename suffixes to exclude during test discovery (e.g. [".live.test.ts"]). */
  excludeTestSuffixes?: ReadonlyArray<string>;
  /** Declarative glob dependency policies keyed by policyId. */
  globPolicies?: Readonly<Record<string, GlobPolicy>>;
  /** Map from repo-relative testFile to glob policy IDs. */
  testGlobPolicies?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Map from repo-relative testFile to external absolute paths to stat/hash. */
  testExternalPaths?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Optional dynamic policy hook invoked with V8 coverage + env. */
  resolveDynamicPolicies?: DynamicPolicyResolver;
  /** Optional extra static fixture extractor (runs alongside built-in `new URL(..., import.meta.url)` extraction). */
  extractExtraStaticDeps?: ExtraStaticDepsExtractor;
  /** Extra env var names to include in envFingerprint. */
  trackedEnvKeys?: ReadonlyArray<string>;
  /** Extra env var suffixes to include in envFingerprint. */
  trackedEnvSuffixes?: ReadonlyArray<string>;
  /** Extra global config files to hash for every test (in addition to deno.json & deno.lock). */
  globalConfigFiles?: ReadonlyArray<string>;
  /** Base arguments passed to `deno test` (default: ["--no-check", "-A"]). */
  denoTestArgs?: ReadonlyArray<string>;
  /** Optional injectable remote KV client (overrides default rmmbr kvMget/kvSet). */
  remoteClient?: RemoteCacheClient | null;
};

export type RunnerOptions = {
  repoRoot: string;
  cacheDir: string;
  granularity: CacheGranularity;
  jobs: number;
  shard: ShardSpec | null;
  force: boolean;
  dryRun: boolean;
  stats: boolean;
  failFast: boolean;
  verbose: boolean;
  envFile: string | null;
  loadDefaultEnv: boolean;
  filter: string | null;
  rmmbrCacheEnabled: boolean;
  rmmbrCacheId: string;
  targets: string[];
};
