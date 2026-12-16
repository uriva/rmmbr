import { app, authenticated, Response404 } from "./webFramework.ts";
import { createRemoteJWKSet, jwtVerify } from "jose";

import {
  getUserPlan,
  handleBillingCheckout,
  handleBillingPortal,
  handleBillingStatus,
  handleBillingSync,
  handleCorsPreflight,
  PLAN_LIMITS,
  recordUsage,
  UPGRADE_URL,
} from "./billing.ts";
import { verifyInstantToken } from "./instantAuth.ts";
import { redisClient } from "./redis.ts";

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

type ApiAuthContext = {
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

const rootHandler = async (request: Request, auth: ApiAuthContext) => {
  const { uid, legacy } = auth;
  const { method, params } = await request.json();
  console.log("incoming request", method);

  if (!legacy) {
    const plan = await getUserPlan(uid);
    const limits = PLAN_LIMITS[plan];

    if (method === "set" || method === "kv:set") {
      const serialized = JSON.stringify(params?.value);
      const sizeBytes = utf8ByteLength(serialized);
      if (sizeBytes > limits.maxEntryBytes) {
        return new Response(
          JSON.stringify({
            error:
              `Entry size (${sizeBytes} bytes) exceeds ${plan} plan limit (${limits.maxEntryBytes} bytes).`,
            plan,
            maxEntryBytes: limits.maxEntryBytes,
            upgradeUrl: UPGRADE_URL,
          }),
          {
            status: 413,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    const monthlyCount = await recordUsage(uid);
    if (monthlyCount > limits.monthlyRequests) {
      return new Response(
        JSON.stringify({
          error:
            `Monthly request limit (${limits.monthlyRequests.toLocaleString()}) exceeded for ${plan} plan.`,
          plan,
          limit: limits.monthlyRequests,
          usage: monthlyCount,
          upgradeUrl: UPGRADE_URL,
        }),
        {
          status: 429,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
  }

  if (method === "get") {
    const { cacheId, key } = params;
    return new Response(
      (await redisClient.get(`${uid}:${cacheId}:${key}`)) ||
        JSON.stringify(null),
    );
  }
  if (method === "delete") {
    const { cacheId, key } = params;
    return new Response(
      JSON.stringify(await redisClient.del(`${uid}:${cacheId}:${key}`)),
    );
  }
  if (method === "set") {
    const { cacheId, key, value, ttl } = params;
    await redisClient.set(
      `${uid}:${cacheId}:${key}`,
      JSON.stringify(value),
      {
        ex: (ttl > maxTtlInSeconds || !ttl) ? maxTtlInSeconds : ttl,
      },
    );
    return new Response(JSON.stringify({}));
  }
  if (method === "kv:get") {
    const { cacheId, key } = params;
    return new Response(
      (await redisClient.get(`${uid}:${cacheId}:${key}`)) ||
        JSON.stringify(null),
    );
  }
  if (method === "kv:set") {
    const { cacheId, key, value, ttl } = params;
    await redisClient.set(
      `${uid}:${cacheId}:${key}`,
      JSON.stringify(value),
      {
        ex: (ttl > maxTtlInSeconds || !ttl) ? maxTtlInSeconds : ttl,
      },
    );
    return new Response(JSON.stringify({}));
  }
  if (method === "kv:del") {
    const { cacheId, key } = params;
    return new Response(
      JSON.stringify(await redisClient.del(`${uid}:${cacheId}:${key}`)),
    );
  }
  if (method === "kv:mget") {
    const { cacheId, keys } = params;
    const values = await redisClient.mget(
      ...keys.map((k: string) => `${uid}:${cacheId}:${k}`),
    );
    return new Response(JSON.stringify(values));
  }
  return new Response("Unknown method", { status: 400 });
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
      createValueTtlCache(verifyApiToken, { ttlMs: 5 * 60 * 1000 }),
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
