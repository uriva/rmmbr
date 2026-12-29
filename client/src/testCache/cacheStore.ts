import { dirname, join } from "@std/path";
import { kvMget, kvSet } from "../index.ts";
import type { HashContext } from "./hashing.ts";
import type {
  CacheCheckResult,
  CacheGranularity,
  RemoteCacheClient,
  TestCacheEntry,
} from "./types.ts";

export const cacheSchemaVersion = 1;
export const remoteMaxEntryBytes = 250 * 1024;
export const remoteTtlSeconds = 30 * 24 * 60 * 60;
export const remoteMgetBatchSize = 50;
export const remoteDrainTimeoutMs = 10_000;
export const defaultRmmbrUrl = "https://rmmbr.net";

const textEncoder = new TextEncoder();

export const entryPathForTest = (
  cacheDir: string,
  testFile: string,
): string => {
  const safeName = testFile.replaceAll(/[^a-zA-Z0-9._-]/g, "__");
  return join(cacheDir, "entries", `${safeName}.json`);
};

export const remoteKeyForTest = (params: {
  granularity: CacheGranularity;
  runtimeFingerprint: string;
  envFingerprint: string;
  testFile: string;
}): string =>
  `v${cacheSchemaVersion}:${params.granularity}:${
    params.runtimeFingerprint.slice(0, 12)
  }:${params.envFingerprint.slice(0, 12)}:${params.testFile}`;

export const isTestCacheEntryShape = (
  value: unknown,
): value is TestCacheEntry => {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.schemaVersion === "number" &&
    typeof v.testFile === "string" &&
    (v.granularity === "two-tier" || v.granularity === "file") &&
    typeof v.runtimeFingerprint === "string" &&
    typeof v.envFingerprint === "string" &&
    typeof v.globalConfigDigest === "string" &&
    typeof v.fullDeps === "object" &&
    v.fullDeps !== null &&
    typeof v.topLevelDeps === "object" &&
    v.topLevelDeps !== null &&
    typeof v.globDeps === "object" &&
    v.globDeps !== null &&
    typeof v.externalDeps === "object" &&
    v.externalDeps !== null &&
    typeof v.alwaysRun === "boolean" &&
    typeof v.durationMs === "number"
  );
};

export const readCacheEntry = async (
  cacheDir: string,
  testFile: string,
): Promise<TestCacheEntry | null> => {
  const path = entryPathForTest(cacheDir, testFile);
  try {
    const raw = await Deno.readTextFile(path);
    const parsed: unknown = JSON.parse(raw);
    return isTestCacheEntryShape(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const writeCacheEntry = async (
  cacheDir: string,
  entry: TestCacheEntry,
): Promise<void> => {
  const path = entryPathForTest(cacheDir, entry.testFile);
  await Deno.mkdir(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp.${crypto.randomUUID()}`;
  await Deno.writeTextFile(tmpPath, JSON.stringify(entry, null, 2));
  await Deno.rename(tmpPath, path);
};

export const verifyParsedCacheEntry = async (params: {
  entry: TestCacheEntry;
  expectedTestFile: string;
  granularity: CacheGranularity;
  runtimeFingerprint: string;
  envFingerprint: string;
  hashCtx: HashContext;
  source: "local" | "remote";
}): Promise<CacheCheckResult> => {
  const { entry } = params;
  if (entry.testFile !== params.expectedTestFile) {
    return { status: "miss", reason: "test-file-mismatch" };
  }
  if (entry.schemaVersion !== cacheSchemaVersion) {
    return { status: "miss", reason: "schema-mismatch" };
  }
  if (entry.alwaysRun) {
    return { status: "miss", reason: "always-run" };
  }
  if (entry.granularity !== params.granularity) {
    return { status: "miss", reason: "granularity-changed" };
  }
  if (entry.runtimeFingerprint !== params.runtimeFingerprint) {
    return { status: "miss", reason: "runtime-changed" };
  }
  if (entry.envFingerprint !== params.envFingerprint) {
    return { status: "miss", reason: "env-changed" };
  }

  const currentGlobalConfig = await params.hashCtx.globalConfigDigest();
  if (entry.globalConfigDigest !== currentGlobalConfig) {
    return { status: "miss", reason: "global-config-changed" };
  }

  const fullDepEntries = Object.entries(entry.fullDeps);
  const fullChecks = await Promise.all(
    fullDepEntries.map(async ([relPath, expectedHash]) => {
      const actual = await params.hashCtx.fullFileHash(relPath);
      if (actual === null) return `deleted:${relPath}`;
      if (actual !== expectedHash) return `changed:${relPath}`;
      return null;
    }),
  );
  const firstFullDiff = fullChecks.find((d) => d !== null);
  if (firstFullDiff) {
    return { status: "miss", reason: firstFullDiff };
  }

  const topLevelDepEntries = Object.entries(entry.topLevelDeps);
  const topLevelChecks = await Promise.all(
    topLevelDepEntries.map(async ([relPath, expected]) => {
      const actualFull = await params.hashCtx.fullFileHash(relPath);
      if (actualFull === null) return `deleted:${relPath}`;
      // Fast path: raw file bytes unchanged -> skeleton is guaranteed unchanged
      if (actualFull === expected.full) return null;
      const actualSkeleton = await params.hashCtx.topLevelFileHash(relPath);
      if (actualSkeleton === null) return `deleted:${relPath}`;
      if (actualSkeleton !== expected.skeleton) {
        return `top-level-changed:${relPath}`;
      }
      return null;
    }),
  );
  const firstTopLevelDiff = topLevelChecks.find((d) => d !== null);
  if (firstTopLevelDiff) {
    return { status: "miss", reason: firstTopLevelDiff };
  }

  const globDepEntries = Object.entries(entry.globDeps);
  const globChecks = await Promise.all(
    globDepEntries.map(async ([policyId, expectedDigest]) => {
      const actual = await params.hashCtx.globDigest(policyId);
      if (actual === null || actual !== expectedDigest) {
        return `glob-changed:${policyId}`;
      }
      return null;
    }),
  );
  const firstGlobDiff = globChecks.find((d) => d !== null);
  if (firstGlobDiff) {
    return { status: "miss", reason: firstGlobDiff };
  }

  const externalDepEntries = Object.entries(entry.externalDeps);
  const externalChecks = await Promise.all(
    externalDepEntries.map(async ([absPath, expectedDigest]) => {
      const actual = await params.hashCtx.externalPathDigest(absPath);
      if (actual !== expectedDigest) {
        return `external-changed:${absPath}`;
      }
      return null;
    }),
  );
  const firstExternalDiff = externalChecks.find((d) => d !== null);
  if (firstExternalDiff) {
    return { status: "miss", reason: firstExternalDiff };
  }

  return { status: "hit", entry, source: params.source };
};

export const verifyCacheEntry = async (params: {
  cacheDir: string;
  testFile: string;
  granularity: CacheGranularity;
  runtimeFingerprint: string;
  envFingerprint: string;
  hashCtx: HashContext;
}): Promise<CacheCheckResult> => {
  const entry = await readCacheEntry(params.cacheDir, params.testFile);
  if (!entry) {
    return { status: "miss", reason: "no-entry" };
  }
  return await verifyParsedCacheEntry({
    entry,
    expectedTestFile: params.testFile,
    granularity: params.granularity,
    runtimeFingerprint: params.runtimeFingerprint,
    envFingerprint: params.envFingerprint,
    hashCtx: params.hashCtx,
    source: "local",
  });
};

export const createRmmbrRemoteClient = (params: {
  token: string;
  cacheId: string;
  url?: string;
  timeoutMs?: number;
  ttl?: number;
}): RemoteCacheClient => {
  const cloudParams = {
    url: params.url ?? defaultRmmbrUrl,
    token: params.token,
    cacheId: params.cacheId,
    ttl: params.ttl ?? remoteTtlSeconds,
    timeoutMs: params.timeoutMs ?? 5000,
    // Disable rmmbr's secondary disk cache because test-cache manages its own atomic .test-cache/v1 store.
    localDir: "",
  };
  const mgetFn = kvMget(cloudParams);
  const setFn = kvSet(cloudParams);
  return {
    mget: (keys: string[]) => mgetFn(keys),
    set: (key: string, value: unknown) => setFn(key, value),
  };
};

export const prefetchRemoteCacheEntries = async (params: {
  remoteClient: RemoteCacheClient;
  testFiles: ReadonlyArray<string>;
  granularity: CacheGranularity;
  runtimeFingerprint: string;
  envFingerprint: string;
  batchSize?: number;
  log?: (line: string) => void;
}): Promise<Map<string, TestCacheEntry>> => {
  const results = new Map<string, TestCacheEntry>();
  if (params.testFiles.length === 0) return results;

  const batchSize = Math.max(1, params.batchSize ?? remoteMgetBatchSize);

  for (let i = 0; i < params.testFiles.length; i += batchSize) {
    const batchFiles = params.testFiles.slice(i, i + batchSize);
    const batchKeys = batchFiles.map((testFile) =>
      remoteKeyForTest({
        granularity: params.granularity,
        runtimeFingerprint: params.runtimeFingerprint,
        envFingerprint: params.envFingerprint,
        testFile,
      })
    );
    try {
      const values = await params.remoteClient.mget(batchKeys);
      for (let j = 0; j < batchFiles.length; j += 1) {
        const candidate = values[j];
        if (isTestCacheEntryShape(candidate)) {
          results.set(batchFiles[j], candidate);
        }
      }
    } catch (err) {
      params.log?.(
        `[rmmbr-cache] prefetch failed for batch (${batchFiles.length} keys): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  return results;
};

export const writeRemoteCacheEntry = async (params: {
  remoteClient: RemoteCacheClient;
  entry: TestCacheEntry;
  maxBytes?: number;
  log?: (line: string) => void;
}): Promise<"written" | "skipped-too-large" | "error"> => {
  const maxBytes = params.maxBytes ?? remoteMaxEntryBytes;
  const serializedBytes = textEncoder.encode(
    JSON.stringify(params.entry),
  ).byteLength;
  if (serializedBytes > maxBytes) {
    return "skipped-too-large";
  }
  const key = remoteKeyForTest({
    granularity: params.entry.granularity,
    runtimeFingerprint: params.entry.runtimeFingerprint,
    envFingerprint: params.entry.envFingerprint,
    testFile: params.entry.testFile,
  });
  try {
    await params.remoteClient.set(key, params.entry);
    return "written";
  } catch (err) {
    params.log?.(
      `[rmmbr-cache] write failed for ${params.entry.testFile}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return "error";
  }
};

export const drainPendingWrites = async (
  pending: ReadonlyArray<Promise<unknown>>,
  timeoutMs: number = remoteDrainTimeoutMs,
): Promise<void> => {
  if (pending.length === 0) return;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timerId = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([Promise.allSettled(pending), timeoutPromise]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
};
