import { app, authenticated, Response404 } from "./webFramework.ts";
import { createRemoteJWKSet, jwtVerify } from "jose";

import {
  handleBillingCheckout,
  handleBillingPortal,
  handleBillingStatus,
  handleBillingSync,
  handleCorsPreflight,
  parsePlanId,
  PLAN_LIMITS,
  planCacheKey,
  type PlanId,
  resolveUserPlanFromDb,
  UPGRADE_URL,
  USAGE_KEY_TTL_SECONDS,
  usageKey,
} from "./billing.ts";
import { verifyInstantToken } from "./instantAuth.ts";
import { execRedisPipeline, redisClient } from "./redis.ts";

const maxTtlInSeconds = 90 * 24 * 60 * 60;

const auth0Tenant = "https://dev-gy4q5ggc5zaobhym.us.auth0.com/";
const Auth0JKWS = createRemoteJWKSet(
  new URL(`${auth0Tenant}.well-known/jwks.json`),
);

const joinColon = (prefix: string) => (suffix: string) => prefix + ":" + suffix;

const redisKey = {
  userToApiTokenSet: joinColon("user-api-token-set"),
  apiTokenToUser: joinColon("api-token"),
};

export type ApiAuthContext = {
  uid: string;
  legacy: boolean;
};

type TtlCacheEntry<T> = { value: T; storedAt: number };

/** Value-only TTL LRU cache that never shares unsettled in-flight Promises across requests. */
export const createValueTtlCache = <T>(
  fn: (key: string) => Promise<T | null>,
  { ttlMs, maxKeys = 100, now = Date.now }: {
    ttlMs: number;
    maxKeys?: number;
    now?: () => number;
  },
): (key: string) => Promise<T | null> => {
  const entries = new Map<string, TtlCacheEntry<T>>();
  const isExpired = (entry: TtlCacheEntry<T>, currentMs: number) =>
    currentMs - entry.storedAt > ttlMs;

  return async (key: string): Promise<T | null> => {
    const currentMs = now();
    const cached = entries.get(key);
    if (cached !== undefined) {
      entries.delete(key);
      if (!isExpired(cached, currentMs)) {
        entries.set(key, cached);
        return cached.value;
      }
    }
    const value = await fn(key);
    if (value !== null) {
      const writeMs = now();
      entries.delete(key);
      entries.set(key, { value, storedAt: writeMs });
      for (const [k, entry] of entries) {
        if (isExpired(entry, writeMs)) entries.delete(k);
      }
      while (entries.size > maxKeys) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    }
    return value;
  };
};

const verifyApiToken = async (
  token: string,
): Promise<ApiAuthContext | null> => {
  const legacyUid = await redisClient.get(redisKey.apiTokenToUser(token));
  if (legacyUid) return { uid: legacyUid, legacy: true };
  const instantUid = await verifyInstantToken(token);
  if (instantUid) return { uid: instantUid, legacy: false };
  return null;
};

/**
 * Wraps an API token verifier with a 5-minute value-only TTL LRU cache that
 * ONLY caches settled non-null auth contexts (never pins null failures or
 * cross-request in-flight Promises).
 */
export const makeCachedApiTokenVerifier = (
  verifier: (token: string) => Promise<ApiAuthContext | null>,
  ttlSeconds = 60 * 5,
): (token: string) => Promise<ApiAuthContext | null> =>
  createValueTtlCache(verifier, { ttlMs: ttlSeconds * 1000 });

const verifyAuth0 = (token: string): Promise<string | null> =>
  jwtVerify(token, Auth0JKWS, {
    issuer: auth0Tenant,
    audience: "rmmbr",
  }).then((x) => x.payload.sub || null).catch(() => null);

type ApiTokenAction = { action: "create" } | {
  action: "delete";
  tokenId: string;
};

const utf8ByteLength = (str: string) => new TextEncoder().encode(str).length;

const entryTooLargeResponse = (
  sizeBytes: number,
  plan: PlanId,
  maxEntryBytes: number,
): Response =>
  new Response(
    JSON.stringify({
      error:
        `Entry size (${sizeBytes} bytes) exceeds ${plan} plan limit (${maxEntryBytes} bytes).`,
      plan,
      maxEntryBytes,
      upgradeUrl: UPGRADE_URL,
    }),
    {
      status: 413,
      headers: { "Content-Type": "application/json" },
    },
  );

const monthlyLimitResponse = (
  monthlyCount: number,
  plan: PlanId,
  limit: number,
): Response =>
  new Response(
    JSON.stringify({
      error:
        `Monthly request limit (${limit.toLocaleString()}) exceeded for ${plan} plan.`,
      plan,
      limit,
      usage: monthlyCount,
      upgradeUrl: UPGRADE_URL,
    }),
    {
      status: 429,
      headers: { "Content-Type": "application/json" },
    },
  );

const clampTtl = (ttl: unknown): number =>
  typeof ttl === "number" && ttl > 0 && ttl <= maxTtlInSeconds
    ? ttl
    : maxTtlInSeconds;

// Short in-memory plan cache for fast pre-write size validation & single-RTT
// unlimited writes without stale quota bypass.
const inMemPlanCache = new Map<string, { plan: PlanId; expiresAt: number }>();
const inMemPlanTtlMs = 60_000;

const getInMemPlan = (uid: string): PlanId | null => {
  const entry = inMemPlanCache.get(uid);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    inMemPlanCache.delete(uid);
    return null;
  }
  return entry.plan;
};

const setInMemPlan = (uid: string, plan: PlanId): void => {
  inMemPlanCache.set(uid, { plan, expiresAt: Date.now() + inMemPlanTtlMs });
  if (inMemPlanCache.size > 1000) {
    const oldest = inMemPlanCache.keys().next().value;
    if (oldest !== undefined) inMemPlanCache.delete(oldest);
  }
};

export const resetServerPlanCache = (): void => {
  inMemPlanCache.clear();
};

const resolvePlanFromPipelineValue = async (
  uid: string,
  rawCachedPlan: unknown,
): Promise<PlanId> => {
  const parsed = parsePlanId(rawCachedPlan);
  if (parsed) {
    setInMemPlan(uid, parsed);
    return parsed;
  }
  const resolved = await resolveUserPlanFromDb(uid);
  setInMemPlan(uid, resolved);
  return resolved;
};

export const rootHandler = async (request: Request, auth: ApiAuthContext) => {
  const { uid, legacy } = auth;
  const { method, params } = await request.json();
  console.log("incoming request", method);

  const isReadMethod = method === "get" || method === "kv:get" ||
    method === "kv:mget";
  const isSetMethod = method === "set" || method === "kv:set";
  const isDelMethod = method === "delete" || method === "kv:del";

  if (!isReadMethod && !isSetMethod && !isDelMethod) {
    return new Response("Unknown method", { status: 400 });
  }

  // Legacy tokens skip plan/usage accounting and execute on 1 TCP connection.
  if (legacy) {
    if (method === "get" || method === "kv:get") {
      const { cacheId, key } = params;
      return new Response(
        (await redisClient.get(`${uid}:${cacheId}:${key}`)) ||
          JSON.stringify(null),
      );
    }
    if (method === "kv:mget") {
      const { cacheId, keys } = params;
      const values = await redisClient.mget(
        ...keys.map((k: string) => `${uid}:${cacheId}:${k}`),
      );
      return new Response(JSON.stringify(values));
    }
    if (isSetMethod) {
      const { cacheId, key, value, ttl } = params;
      await redisClient.set(
        `${uid}:${cacheId}:${key}`,
        JSON.stringify(value),
        { ex: clampTtl(ttl) },
      );
      return new Response(JSON.stringify({}));
    }
    const { cacheId, key } = params;
    return new Response(
      JSON.stringify(await redisClient.del(`${uid}:${cacheId}:${key}`)),
    );
  }

  const pKey = planCacheKey(uid);
  const uKey = usageKey(uid);

  // Non-legacy READS: pipeline plan lookup + usage accounting + data read onto
  // ONE single TCP connection (down from 3 sequential sockets).
  if (isReadMethod) {
    const isEmptyMget = method === "kv:mget" &&
      (!Array.isArray(params?.keys) || params.keys.length === 0);
    const readCmd: (string | number)[] | null = method === "kv:mget"
      ? (isEmptyMget ? null : [
        "MGET",
        ...params.keys.map((k: string) => `${uid}:${params.cacheId}:${k}`),
      ])
      : ["GET", `${uid}:${params.cacheId}:${params.key}`];

    const commands: (string | number)[][] = [
      ["GET", pKey],
      ["INCR", uKey],
      ["EXPIRE", uKey, USAGE_KEY_TTL_SECONDS],
      ...(readCmd ? [readCmd] : []),
    ];
    const results = await execRedisPipeline(commands);
    const plan = await resolvePlanFromPipelineValue(uid, results[0]);
    const monthlyCount = Number(results[1] ?? 0);
    const limits = PLAN_LIMITS[plan];

    if (monthlyCount > limits.monthlyRequests) {
      return monthlyLimitResponse(monthlyCount, plan, limits.monthlyRequests);
    }

    if (method === "kv:mget") {
      return new Response(JSON.stringify(isEmptyMget ? [] : results[3] ?? []));
    }
    return new Response((results[3] as string | null) || JSON.stringify(null));
  }

  // Non-legacy WRITES / DELETES:
  const serializedValue = isSetMethod ? JSON.stringify(params?.value) : "";
  const sizeBytes = isSetMethod ? utf8ByteLength(serializedValue) : 0;

  // Fast-path for `unlimited` plan (when cached in-mem): check entry size and
  // pipeline usage INCR + EXPIRE + SET/DEL onto ONE single TCP connection.
  const memPlan = getInMemPlan(uid);
  if (memPlan === "unlimited") {
    const limits = PLAN_LIMITS.unlimited;
    if (isSetMethod && sizeBytes > limits.maxEntryBytes) {
      return entryTooLargeResponse(sizeBytes, memPlan, limits.maxEntryBytes);
    }
    const writeCmd: (string | number)[] = isSetMethod
      ? [
        "SET",
        `${uid}:${params.cacheId}:${params.key}`,
        serializedValue,
        "EX",
        clampTtl(params?.ttl),
      ]
      : ["DEL", `${uid}:${params.cacheId}:${params.key}`];
    const results = await execRedisPipeline([
      ["INCR", uKey],
      ["EXPIRE", uKey, USAGE_KEY_TTL_SECONDS],
      writeCmd,
    ]);
    return new Response(
      isSetMethod
        ? JSON.stringify({})
        : JSON.stringify(Number(results[2] ?? 0)),
    );
  }

  // Pre-validate size against known non-unlimited plan before touching Redis.
  if (isSetMethod && memPlan) {
    const limits = PLAN_LIMITS[memPlan];
    if (sizeBytes > limits.maxEntryBytes) {
      return entryTooLargeResponse(sizeBytes, memPlan, limits.maxEntryBytes);
    }
  }

  // Check plan & increment usage in a single pipelined TCP call before mutating.
  const [rawPlan, rawCount] = await execRedisPipeline([
    ["GET", pKey],
    ["INCR", uKey],
    ["EXPIRE", uKey, USAGE_KEY_TTL_SECONDS],
  ]);
  const plan = await resolvePlanFromPipelineValue(uid, rawPlan);
  const limits = PLAN_LIMITS[plan];
  const monthlyCount = Number(rawCount ?? 0);

  if (isSetMethod && sizeBytes > limits.maxEntryBytes) {
    return entryTooLargeResponse(sizeBytes, plan, limits.maxEntryBytes);
  }
  if (monthlyCount > limits.monthlyRequests) {
    return monthlyLimitResponse(monthlyCount, plan, limits.monthlyRequests);
  }

  if (isSetMethod) {
    await redisClient.set(
      `${uid}:${params.cacheId}:${params.key}`,
      serializedValue,
      { ex: clampTtl(params?.ttl) },
    );
    return new Response(JSON.stringify({}));
  }

  return new Response(
    JSON.stringify(
      await redisClient.del(`${uid}:${params.cacheId}:${params.key}`),
    ),
  );
};

const apiTokenPostHandler = (request: Request, uid: string) =>
  request.json().then(
    (call: ApiTokenAction) => {
      if (call.action === "create") {
        const token = crypto.randomUUID();
        const tx = redisClient.tx();
        tx.rpush(redisKey.userToApiTokenSet(uid), token);
        tx.set(redisKey.apiTokenToUser(token), uid);
        return tx.flush().then(() => new Response(JSON.stringify(token)));
      }
      if (call.action === "delete") {
        return getApiTokens(uid).then((tokens) => {
          const tokensToDelete = tokens.filter((t) =>
            t.startsWith(call.tokenId)
          );
          if (tokensToDelete.length == 0) {
            return Response404();
          } else if (tokensToDelete.length > 1) {
            return new Response("Ambiguous token ID", { status: 403 });
          }
          const deletedToken = tokensToDelete[0];
          const tx = redisClient.tx();
          tx.lrem(
            redisKey.userToApiTokenSet(uid),
            1,
            deletedToken,
          );
          tx.del(redisKey.apiTokenToUser(deletedToken));
          return tx.flush().then(() =>
            new Response(JSON.stringify(deletedToken))
          );
        });
      }
      return new Response("Unknown command", { status: 403 });
    },
  );

const getApiTokens = (uid: string) =>
  redisClient.lrange(redisKey.userToApiTokenSet(uid), 0, -1);

export const handleRequest = app({
  "/": {
    POST: authenticated(
      makeCachedApiTokenVerifier(verifyApiToken),
      rootHandler,
    ),
    GET: () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://hi.rmmbr.net/" },
      }),
  },
  "/api-token/": {
    GET: authenticated(
      verifyAuth0,
      (_, uid) =>
        getApiTokens(uid).then((tokens) =>
          new Response(JSON.stringify(tokens))
        ),
    ),
    POST: authenticated(verifyAuth0, apiTokenPostHandler),
  },
  "/billing/status": {
    GET: handleBillingStatus,
    OPTIONS: handleCorsPreflight,
  },
  "/billing/sync": {
    POST: handleBillingSync,
    OPTIONS: handleCorsPreflight,
  },
  "/billing/checkout": {
    POST: handleBillingCheckout,
    OPTIONS: handleCorsPreflight,
  },
  "/billing/portal": {
    POST: handleBillingPortal,
    OPTIONS: handleCorsPreflight,
  },
});

if (import.meta.main) {
  Deno.serve(
    { port: parseInt(Deno.env.get("PORT") || "8000") },
    handleRequest,
  );
}
