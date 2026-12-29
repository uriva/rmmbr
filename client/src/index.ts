import {
  type CustomKeyFn,
  decrypt,
  encrypt,
  inputToCacheKey,
  isEncrypted,
  jsonStableStringify,
  sha256,
} from "./crypto.ts";

import { dirname, join } from "@std/path";

const writeStringToFile = (filePath: string, s: string) =>
  Deno.mkdir(dirname(filePath), { recursive: true }).then(() =>
    Deno.writeTextFile(filePath, s)
  );

const writeStringAtomically = async (
  filePath: string,
  content: string,
): Promise<void> => {
  await Deno.mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    await Deno.writeTextFile(tmpPath, content);
    await Deno.rename(tmpPath, filePath);
  } catch (err) {
    await Deno.remove(tmpPath).catch(() => {});
    throw err;
  }
};

const pathToCache = (name: string) => `.rmmbr/${name}.json`;
const serialize = <Output>(x: Cache<Output>) =>
  JSON.stringify(Object.entries(x));

const readFileWithDefault = <T>(defaultF: () => T, filePath: string) =>
  Deno.readTextFile(filePath).catch(defaultF);

// deno-lint-ignore no-explicit-any
type CachedFunctionOutput = any;

const deserialize = <Output>(str: string): Cache<Output> =>
  Object.fromEntries(
    JSON.parse(str).map(([k, v]: [string, CachedFunctionOutput]) => [k, v]),
  );

// deno-lint-ignore no-explicit-any
export type Func = (...x: any[]) => Promise<CachedFunctionOutput>;

/** A function that wraps an async function with caching behavior, preserving its type signature. */
export type CacheWrapper = <F extends Func>(f: F) => F;

type AbstractCacheParams<F extends Func> = {
  key: (...x: Parameters<F>) => string;
  f: F;
  read: (key: string) => ReturnType<F>;
  write: (key: string, value: Awaited<ReturnType<F>>) => Promise<void>;
  forceWrite?: boolean;
  maxInMemKeys?: number;
  ttl?: number;
};

type Cache<Output> = Record<string, Output>;

const newCache = <Output>(): Cache<Output> => ({});

const makeLocalReadWrite = <Output>(name: string): {
  read: (key: string) => Promise<Output>;
  write: (key: string, value: Output) => Promise<void>;
} => {
  let cache: null | Cache<Output> = null;
  const getCache = () =>
    cache ? Promise.resolve(cache) : readFileWithDefault(
      () => serialize(newCache<Output>()),
      pathToCache(name),
    )
      .then((x) => x.toString())
      .then(deserialize<Output>)
      .then((newCache) => {
        cache = newCache;
        return newCache;
      });
  return {
    read: (key: string) =>
      getCache().then((cache: Cache<Output>) =>
        key in cache
          ? cache[key]
          : Promise.reject(new Error("key not in cache"))
      ),
    write: async (key: string, value: Output) => {
      const cache = await getCache();
      cache[key] = value;
      return writeStringToFile(pathToCache(name), serialize(cache));
    },
  };
};

// --- Atomic per-key L1 disk cache (parallel-safe, TTL-aware) ---

type DiskCacheEntry = {
  value: CachedFunctionOutput;
  expiresAt: number | null;
};

const safeEnvGet = (name: string): string | undefined => {
  try {
    return typeof Deno !== "undefined" ? Deno.env.get(name) : undefined;
  } catch {
    // Callers running without --allow-env fall back gracefully.
    return undefined;
  }
};

const resolveLocalDir = (
  params: { localDir?: string },
): string | undefined => {
  if (params.localDir !== undefined) {
    const trimmed = params.localDir.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  const fromEnv = safeEnvGet("RMMBR_LOCAL_DIR")?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
};

const sanitizeCacheIdForPath = (cacheId: string): string => {
  const sanitized = cacheId.replaceAll(/[^A-Za-z0-9._-]/g, "_");
  if (sanitized.length === 0 || sanitized === "." || sanitized === "..") {
    return sha256(cacheId);
  }
  return sanitized.length > 120
    ? `${sanitized.slice(0, 80)}_${sha256(cacheId).slice(0, 16)}`
    : sanitized;
};

const diskEntryPath = (
  localDir: string,
  cacheId: string,
  key: string,
): string =>
  join(localDir, sanitizeCacheIdForPath(cacheId), `${sha256(key)}.json`);

const readDiskEntry = async (
  localDir: string,
  cacheId: string,
  key: string,
): Promise<{ hit: true; value: CachedFunctionOutput } | { hit: false }> => {
  const path = diskEntryPath(localDir, cacheId, key);
  try {
    const raw = await Deno.readTextFile(path);
    const parsed = JSON.parse(raw) as DiskCacheEntry;
    if (!parsed || typeof parsed !== "object" || !("value" in parsed)) {
      return { hit: false };
    }
    if (
      typeof parsed.expiresAt === "number" &&
      Date.now() > parsed.expiresAt
    ) {
      await Deno.remove(path).catch(() => {});
      return { hit: false };
    }
    return { hit: true, value: parsed.value };
  } catch {
    return { hit: false };
  }
};

const writeDiskEntry = async (
  localDir: string,
  cacheId: string,
  key: string,
  value: CachedFunctionOutput,
  ttl?: number,
): Promise<void> => {
  const path = diskEntryPath(localDir, cacheId, key);
  const entry: DiskCacheEntry = {
    value,
    expiresAt: ttl !== undefined ? Date.now() + ttl * 1000 : null,
  };
  await writeStringAtomically(path, JSON.stringify(entry));
};

const deleteDiskEntry = async (
  localDir: string,
  cacheId: string,
  key: string,
): Promise<void> => {
  const path = diskEntryPath(localDir, cacheId, key);
  await Deno.remove(path).catch(() => {});
};

const writePromises = new Set<Promise<void>>();

const enrollPromise = (writePromise: Promise<void>) => {
  writePromises.add(writePromise);
  writePromise.finally(() => writePromises.delete(writePromise));
};

const abstractCache = <F extends Func>({
  key,
  f,
  read,
  write,
  forceWrite,
  maxInMemKeys = 100,
  ttl,
}: AbstractCacheParams<F>): F => {
  const inMemory = new Map<
    string,
    { promise: ReturnType<F>; storedAt: number }
  >();
  const inFlight = new Map<string, ReturnType<F>>();

  const isExpired = (storedAt: number): boolean =>
    ttl !== undefined && Date.now() - storedAt > ttl * 1000;

  const setInMemory = (k: string, promise: ReturnType<F>) => {
    if (maxInMemKeys <= 0) return;
    if (inMemory.has(k)) {
      inMemory.delete(k);
    }
    inMemory.set(k, { promise, storedAt: Date.now() });
    while (inMemory.size > maxInMemKeys) {
      const oldest = inMemory.keys().next().value;
      if (oldest !== undefined) inMemory.delete(oldest);
    }
  };

  const getFromMemory = (k: string): ReturnType<F> | undefined => {
    const entry = inMemory.get(k);
    if (!entry) return undefined;
    if (isExpired(entry.storedAt)) {
      inMemory.delete(k);
      return undefined;
    }
    inMemory.delete(k);
    inMemory.set(k, entry);
    return entry.promise;
  };

  return ((...x: Parameters<F>) => {
    const keyResult = key(...x);
    if (!forceWrite) {
      const cached = getFromMemory(keyResult);
      if (cached) return cached;
      if (inFlight.has(keyResult)) {
        return inFlight.get(keyResult)!;
      }
    }

    const promise = (
      forceWrite
        ? Promise.reject(new Error("forced write is on"))
        : read(keyResult)
    )
      .then((value) => {
        const resolved = Promise.resolve(value) as ReturnType<F>;
        setInMemory(keyResult, resolved);
        return value;
      })
      .catch(() =>
        f(...x).then((y) => {
          enrollPromise(
            write(keyResult, y).catch((e) => {
              if (!(e instanceof RmmbrUnauthorizedError)) {
                console.error("failed writing to rmmbr cache", e);
              }
            }),
          );
          const resolved = Promise.resolve(y) as ReturnType<F>;
          setInMemory(keyResult, resolved);
          return y;
        })
      )
      .finally(() => {
        inFlight.delete(keyResult);
      }) as ReturnType<F>;

    if (!forceWrite) {
      inFlight.set(keyResult, promise);
    }
    return promise;
  }) as unknown as F;
};

/** Waits for all pending cache write operations to complete. */
export const waitAllWrites = async (): Promise<void> => {
  while (writePromises.size) {
    await Promise.all(Array.from(writePromises));
  }
};

type MemParams = {
  ttl?: number;
  customKeyFn?: CustomKeyFn;
  forceWrite?: boolean;
  maxInMemKeys?: number;
};

type MemEntry<Output> = { value: Output; storedAt: number };

const defaultMemMaxKeys = 100;

/**
 * In-memory cache with optional TTL (in seconds).
 *
 * The backing store is a bounded LRU and expired entries are swept on write as
 * well as on read, so a key that is written once and never read again cannot
 * accumulate for the lifetime of the process.
 */
export const memCache =
  ({ ttl, customKeyFn, forceWrite, maxInMemKeys }: MemParams): CacheWrapper =>
  <F extends Func>(f: F): F => {
    const entries = new Map<string, MemEntry<Awaited<ReturnType<F>>>>();
    const maxKeys = maxInMemKeys ?? defaultMemMaxKeys;
    const isExpired = ({ storedAt }: MemEntry<Awaited<ReturnType<F>>>) =>
      ttl !== undefined && Date.now() - storedAt > ttl * 1000;

    const forget = (
      shouldDrop: (entry: MemEntry<Awaited<ReturnType<F>>>) => boolean,
    ) =>
      Array.from(entries.entries()).forEach(([key, entry]) => {
        if (shouldDrop(entry)) entries.delete(key);
      });

    const read = (key: string) => {
      const entry = entries.get(key);
      if (entry === undefined || isExpired(entry)) {
        entries.delete(key);
        return Promise.reject(new Error("key not in cache"));
      }
      entries.delete(key);
      entries.set(key, entry);
      return Promise.resolve(entry.value);
    };

    const write = (key: string, value: Awaited<ReturnType<F>>) => {
      entries.delete(key);
      entries.set(key, { value, storedAt: Date.now() });
      forget(isExpired);
      Array.from(entries.keys())
        .slice(0, Math.max(0, entries.size - maxKeys))
        .forEach((oldest) => entries.delete(oldest));
      return Promise.resolve();
    };

    return abstractCache({
      key: inputToCacheKey<Parameters<F>>("", customKeyFn),
      f,
      // `entries` above is already a bounded LRU that enforces the ttl, so the
      // generic hot layer must stay off: it is ttl-blind and would serve stale
      // values for up to maxInMemKeys keys past their expiry.
      maxInMemKeys: 0,
      // @ts-expect-error Promise<Awaited<Awaited<X>>> is just Promise<X>
      read,
      write,
      forceWrite,
    });
  };

const localCache = (
  params: LocalCacheParams,
): CacheWrapper =>
<F extends Func>(f: F): F => {
  const { cacheId, customKeyFn, forceWrite, maxInMemKeys, ttl } = params;
  const localDir = resolveLocalDir(params);
  if (localDir) {
    return abstractCache({
      forceWrite,
      maxInMemKeys,
      ttl,
      key: inputToCacheKey<Parameters<F>>("", customKeyFn),
      f,
      read: (key) =>
        readDiskEntry(localDir, cacheId, key).then((res) =>
          res.hit ? res.value : Promise.reject(new Error("key not in cache"))
        ) as ReturnType<F>,
      write: (key, value) => writeDiskEntry(localDir, cacheId, key, value, ttl),
    });
  }
  // @ts-expect-error Promise+Awaited = nothing
  return abstractCache({
    forceWrite,
    maxInMemKeys,
    ttl,
    key: inputToCacheKey<Parameters<F>>("", customKeyFn),
    f,
    ...makeLocalReadWrite<Awaited<ReturnType<F>>>(cacheId),
  });
};

// --- Resilience: retries with jitter + per-token 401 circuit breaker ---

// deno-lint-ignore no-explicit-any
type ServerParams = any;

const defaultTimeoutMs = 1000;
const defaultRetryDelaysMs: ReadonlyArray<number> = [200, 600];

const resolveTimeoutMs = (params: CloudCacheParams): number =>
  params.timeoutMs ??
    (params.timeout !== undefined ? params.timeout * 1000 : defaultTimeoutMs);

const resolveRetryDelaysMs = (
  params: CloudCacheParams,
): ReadonlyArray<number> => params.retryDelaysMs ?? defaultRetryDelaysMs;

export class RmmbrUnauthorizedError extends Error {
  readonly status = 401;
  constructor(message: string) {
    super(message);
    this.name = "RmmbrUnauthorizedError";
  }
}

class RetryableHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "RetryableHttpError";
    this.status = status;
  }
}

const unauthorizedTokenKeys = new Set<string>();

const tokenCircuitKey = (url: string, token: string): string =>
  sha256(`${url}\0${token}`);

/** Returns true if the given (url, token) pair tripped the 401 circuit breaker. */
export const isTokenUnauthorized = (url: string, token: string): boolean =>
  unauthorizedTokenKeys.has(tokenCircuitKey(url, token));

/** Resets the in-process per-token 401 circuit breaker (useful in tests or after token rotation). */
export const resetUnauthorizedTokens = (): void => {
  unauthorizedTokenKeys.clear();
};

const tripUnauthorizedCircuit = (url: string, token: string): void => {
  const key = tokenCircuitKey(url, token);
  if (!unauthorizedTokenKeys.has(key)) {
    unauthorizedTokenKeys.add(key);
    console.error(
      `rmmbr HTTP 401 Unauthorized for ${url}; disabling remote rmmbr requests for this token in the current process (falling back to local cache / passthrough).`,
    );
  }
};

const isRetryableError = (err: unknown): boolean => {
  if (err instanceof RmmbrUnauthorizedError) return false;
  if (err instanceof RetryableHttpError) return true;
  if (err instanceof DOMException) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    return err.name === "TimeoutError" || err.name === "AbortError";
  }
  return false;
};

const jitteredDelayMs = (baseMs: number): number => {
  if (baseMs <= 0) return 0;
  return Math.round(baseMs * (0.75 + Math.random() * 0.5));
};

const sleepMs = (ms: number): Promise<void> =>
  ms <= 0
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, ms));

const readOkResponseText =
  (url: string, token: string, method: string) => async (x: Response) => {
    const text = await x.text();
    if (!x.ok) {
      const msg = `rmmbr ${method} HTTP ${x.status} ${x.statusText}${
        text ? `: ${text.slice(0, 200)}` : ""
      }`;
      if (x.status === 401) {
        tripUnauthorizedCircuit(url, token);
        throw new RmmbrUnauthorizedError(msg);
      }
      if (x.status === 429 || x.status >= 500) {
        throw new RetryableHttpError(x.status, msg);
      }
      throw new Error(msg);
    }
    return text;
  };

const postJsonWithResilience = async (
  url: string,
  token: string,
  method: "set" | "get" | "kv:get" | "kv:set" | "kv:del" | "kv:mget",
  params: ServerParams,
  timeoutMs: number = defaultTimeoutMs,
  retryDelaysMs: ReadonlyArray<number> = defaultRetryDelaysMs,
): Promise<CachedFunctionOutput> => {
  if (isTokenUnauthorized(url, token)) {
    throw new RmmbrUnauthorizedError(
      `rmmbr ${method} skipped: token previously returned HTTP 401`,
    );
  }

  let lastError: unknown;
  const maxAttempts = retryDelaysMs.length + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await readOkResponseText(url, token, method)(response);
      return parseWithDiagnostics(method)(text);
    } catch (err) {
      lastError = err;
      if (attempt + 1 >= maxAttempts || !isRetryableError(err)) {
        throw err;
      }
      await sleepMs(jitteredDelayMs(retryDelaysMs[attempt]));
    }
  }

  throw lastError;
};

const callAPI = (
  url: string,
  token: string,
  method: "set" | "get",
  params: ServerParams,
  timeoutMs: number = defaultTimeoutMs,
  retryDelaysMs: ReadonlyArray<number> = defaultRetryDelaysMs,
): Promise<CachedFunctionOutput> =>
  postJsonWithResilience(url, token, method, params, timeoutMs, retryDelaysMs);

const assertString = (
  s: string | null | undefined,
  message: string,
): string => {
  if (!s) throw message;
  return s;
};

const urlParamMissing =
  'Missing `url` parameter for backend. Try with "https://rmmbr.net".';
const tokenParamMissing =
  "Missing `token` parameter. You can produce a token using `rmmbr token -g` command.";

const setRemote =
  (params: CloudCacheParams) =>
  (key: string, value: CachedFunctionOutput): Promise<CachedFunctionOutput> =>
    callAPI(
      assertString(params.url, urlParamMissing),
      assertString(params.token, tokenParamMissing),
      "set",
      { key, value, ttl: params.ttl, cacheId: params.cacheId },
      resolveTimeoutMs(params),
      resolveRetryDelaysMs(params),
    );

const getRemote = (params: CloudCacheParams) => (key: string) =>
  callAPI(
    assertString(params.url, urlParamMissing),
    assertString(params.token, tokenParamMissing),
    "get",
    { key, cacheId: params.cacheId },
    resolveTimeoutMs(params),
    resolveRetryDelaysMs(params),
  );

export type CacheParams = LocalCacheParams | CloudCacheParams;

type LocalCacheParams = {
  cacheId: string;
  forceWrite?: boolean;
  customKeyFn?: CustomKeyFn;
  maxInMemKeys?: number;
  localDir?: string;
  ttl?: number;
};

type CloudCacheParams = {
  cacheId: string;
  token: string;
  url: string;
  ttl?: number;
  encryptionKey?: string;
  customKeyFn?: CustomKeyFn;
  forceWrite?: boolean;
  maxInMemKeys?: number;
  timeout?: number;
  timeoutMs?: number;
  localDir?: string;
  retryDelaysMs?: number[];
};

/** Cache function results locally (file system) or remotely (rmmbr server), with optional encryption and hybrid L1 disk caching. */
export const cache = (params: CacheParams): CacheWrapper =>
  "token" in params ? cloudCache(params) : localCache(params);

const maybeDecrypt = (
  encryptionKey: string | undefined,
  raw: CachedFunctionOutput,
): Promise<CachedFunctionOutput> =>
  encryptionKey
    ? decrypt(encryptionKey)(raw).then(JSON.parse)
    : Promise.resolve(raw);

const cloudCache =
  (params: CloudCacheParams): CacheWrapper => <F extends Func>(f: F): F => {
    const localDir = resolveLocalDir(params);
    return abstractCache({
      forceWrite: params.forceWrite,
      maxInMemKeys: params.maxInMemKeys,
      ttl: params.ttl,
      key: inputToCacheKey<Parameters<F>>(
        params.encryptionKey || "",
        params.customKeyFn,
      ),
      f,
      read: (async (key: string) => {
        if (localDir) {
          const disk = await readDiskEntry(localDir, params.cacheId, key);
          if (disk.hit) {
            return await maybeDecrypt(params.encryptionKey, disk.value);
          }
        }
        const remoteVal = await getRemote(params)(key);
        if (remoteVal === null || remoteVal === undefined) {
          throw new Error("key not in cache");
        }
        if (localDir) {
          enrollPromise(
            writeDiskEntry(
              localDir,
              params.cacheId,
              key,
              remoteVal,
              params.ttl,
            ).catch(() => {}),
          );
        }
        return await maybeDecrypt(params.encryptionKey, remoteVal);
      }) as (key: string) => ReturnType<F>,
      write: async (key: string, value: Awaited<ReturnType<F>>) => {
        const storedValue = params.encryptionKey
          ? await encrypt(params.encryptionKey)(jsonStableStringify(value))
          : value;
        const writes: Promise<unknown>[] = [];
        if (localDir) {
          writes.push(
            writeDiskEntry(
              localDir,
              params.cacheId,
              key,
              storedValue,
              params.ttl,
            ),
          );
        }
        writes.push(
          setRemote(params)(key, storedValue).catch((err) => {
            if (err instanceof RmmbrUnauthorizedError) return;
            throw err;
          }),
        );
        const results = await Promise.allSettled(writes);
        const firstRejected = results.find(
          (r): r is PromiseRejectedResult => r.status === "rejected",
        );
        if (firstRejected) {
          throw firstRejected.reason;
        }
      },
    });
  };

// --- KV API ---

const parseWithDiagnostics =
  (method: string) => (text: string): CachedFunctionOutput => {
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(
        `rmmbr ${method} response not valid JSON. body length=${text.length}, body=${
          JSON.stringify(text.slice(0, 500))
        }, original error: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

const kvCallAPI = (
  url: string,
  token: string,
  method: "kv:get" | "kv:set" | "kv:del" | "kv:mget",
  params: ServerParams,
  timeoutMs: number = defaultTimeoutMs,
  retryDelaysMs: ReadonlyArray<number> = defaultRetryDelaysMs,
): Promise<CachedFunctionOutput> =>
  postJsonWithResilience(url, token, method, params, timeoutMs, retryDelaysMs);

const kvGetRaw = (params: CloudCacheParams) => (key: string) =>
  kvCallAPI(
    assertString(params.url, urlParamMissing),
    assertString(params.token, tokenParamMissing),
    "kv:get",
    { key, cacheId: params.cacheId },
    resolveTimeoutMs(params),
    resolveRetryDelaysMs(params),
  );

const kvSetRaw =
  (params: CloudCacheParams) => (key: string, value: CachedFunctionOutput) =>
    kvCallAPI(
      assertString(params.url, urlParamMissing),
      assertString(params.token, tokenParamMissing),
      "kv:set",
      { key, value, ttl: params.ttl, cacheId: params.cacheId },
      resolveTimeoutMs(params),
      resolveRetryDelaysMs(params),
    );

const kvDelRaw = (params: CloudCacheParams) => (key: string) =>
  kvCallAPI(
    assertString(params.url, urlParamMissing),
    assertString(params.token, tokenParamMissing),
    "kv:del",
    { key, cacheId: params.cacheId },
    resolveTimeoutMs(params),
    resolveRetryDelaysMs(params),
  );

const kvMgetRaw = (params: CloudCacheParams) => (keys: string[]) =>
  kvCallAPI(
    assertString(params.url, urlParamMissing),
    assertString(params.token, tokenParamMissing),
    "kv:mget",
    { keys, cacheId: params.cacheId },
    resolveTimeoutMs(params),
    resolveRetryDelaysMs(params),
  );

const decryptValue = (encryptionKey: string) => (value: unknown) =>
  isEncrypted(value)
    ? decrypt(encryptionKey)(value).then(JSON.parse)
    : Promise.resolve(value);

const encryptValue = (encryptionKey: string) => (value: unknown) =>
  encrypt(encryptionKey)(jsonStableStringify(value));

export const kvGet =
  (params: CloudCacheParams) => async (key: string): Promise<unknown> => {
    const localDir = resolveLocalDir(params);
    if (localDir) {
      const disk = await readDiskEntry(localDir, params.cacheId, key);
      if (disk.hit) {
        return disk.value && params.encryptionKey
          ? await decryptValue(params.encryptionKey)(disk.value)
          : disk.value;
      }
    }
    try {
      const value = await kvGetRaw(params)(key);
      if (localDir && value !== null && value !== undefined) {
        await writeDiskEntry(
          localDir,
          params.cacheId,
          key,
          value,
          params.ttl,
        ).catch(() => {});
      }
      return value && params.encryptionKey
        ? await decryptValue(params.encryptionKey)(value)
        : value;
    } catch (e) {
      if (!(e instanceof RmmbrUnauthorizedError)) {
        console.error("rmmbr kv:get failed; returning cache miss", e);
      }
      return null;
    }
  };

export const kvSet =
  (params: CloudCacheParams) =>
  async (key: string, value: unknown): Promise<void> => {
    const localDir = resolveLocalDir(params);
    try {
      const payload = params.encryptionKey
        ? await encryptValue(params.encryptionKey)(value)
        : value;
      if (localDir) {
        await writeDiskEntry(
          localDir,
          params.cacheId,
          key,
          payload,
          params.ttl,
        ).catch(() => {});
      }
      await kvSetRaw(params)(key, payload);
    } catch (e) {
      if (!(e instanceof RmmbrUnauthorizedError)) {
        console.error("rmmbr kv:set failed", e);
      }
    }
  };

export const kvDel =
  (params: CloudCacheParams) => async (key: string): Promise<void> => {
    const localDir = resolveLocalDir(params);
    if (localDir) {
      await deleteDiskEntry(localDir, params.cacheId, key);
    }
    try {
      await kvDelRaw(params)(key);
    } catch (e) {
      if (!(e instanceof RmmbrUnauthorizedError)) {
        console.error("rmmbr kv:del failed", e);
      }
    }
  };

export const kvMget =
  (params: CloudCacheParams) => async (keys: string[]): Promise<unknown[]> => {
    if (keys.length === 0) return [];
    const localDir = resolveLocalDir(params);
    const results: unknown[] = keys.map(() => null);
    const missIndices: number[] = [];

    if (localDir) {
      const diskHits = await Promise.all(
        keys.map((key) => readDiskEntry(localDir, params.cacheId, key)),
      );
      for (let i = 0; i < keys.length; i++) {
        const hit = diskHits[i];
        if (hit.hit) {
          results[i] = hit.value && params.encryptionKey
            ? await decryptValue(params.encryptionKey)(hit.value)
            : hit.value;
        } else {
          missIndices.push(i);
        }
      }
      if (missIndices.length === 0) return results;
    } else {
      for (let i = 0; i < keys.length; i++) missIndices.push(i);
    }

    const missKeys = missIndices.map((i) => keys[i]);
    try {
      const values = await kvMgetRaw(params)(missKeys);
      const parsed = (values as (string | null)[]).map((v) =>
        v ? JSON.parse(v) : null
      );
      await Promise.all(
        parsed.map(async (rawVal, idx) => {
          const origIdx = missIndices[idx];
          if (rawVal === null || rawVal === undefined) {
            results[origIdx] = null;
            return;
          }
          if (localDir) {
            await writeDiskEntry(
              localDir,
              params.cacheId,
              keys[origIdx],
              rawVal,
              params.ttl,
            ).catch(() => {});
          }
          results[origIdx] = params.encryptionKey
            ? await decryptValue(params.encryptionKey)(rawVal)
            : rawVal;
        }),
      );
      return results;
    } catch (e) {
      if (!(e instanceof RmmbrUnauthorizedError)) {
        console.error("rmmbr kv:mget failed; returning cache misses", e);
      }
      return results;
    }
  };
