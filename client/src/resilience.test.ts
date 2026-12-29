import { assertEquals } from "@std/testing/asserts";
import {
  cache,
  isTokenUnauthorized,
  kvDel,
  kvGet,
  kvMget,
  kvSet,
  resetUnauthorizedTokens,
  waitAllWrites,
} from "./index.ts";

Deno.test("hybrid L1 atomic disk cache serves hits with 0 network requests and backfills L1 on L2 hits", async () => {
  resetUnauthorizedTokens();
  const localDir = await Deno.makeTempDir({ prefix: "rmmbr_l1_test_" });
  const remoteStore = new Map<string, unknown>();
  const remoteCalls: string[] = [];

  const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
    const body = await req.json();
    remoteCalls.push(body.method);
    const k = `${body.params.cacheId}:${body.params.key}`;
    if (body.method === "get") {
      return new Response(
        remoteStore.has(k)
          ? JSON.stringify(remoteStore.get(k))
          : JSON.stringify(null),
      );
    }
    if (body.method === "set") {
      remoteStore.set(k, body.params.value);
      return new Response(JSON.stringify({}));
    }
    return new Response("unknown", { status: 400 });
  });
  const url = `http://127.0.0.1:${server.addr.port}`;

  try {
    // 1. Cold miss: computes, writes both L1 disk and L2 remote.
    let innerCalls = 0;
    const makeFn = () =>
      cache({
        cacheId: "hybrid/space id",
        url,
        token: "tok-hybrid",
        localDir,
        retryDelaysMs: [5, 10],
      })((n: number) => {
        innerCalls += 1;
        return Promise.resolve({ doubled: n * 2 });
      });

    assertEquals(await makeFn()(21), { doubled: 42 });
    await waitAllWrites();
    assertEquals(innerCalls, 1);
    assertEquals(remoteCalls, ["get", "set"]);

    // 2. Fresh wrapped instance (empty in-memory LRU) hits L1 disk with ZERO remote calls.
    remoteCalls.length = 0;
    assertEquals(await makeFn()(21), { doubled: 42 });
    assertEquals(innerCalls, 1);
    assertEquals(remoteCalls, []);

    // 3. L2 hit backfills L1 disk: clear L1 dir, call fresh instance -> 1 remote get,
    //    then next fresh instance hits L1 with 0 remote calls.
    await Deno.remove(localDir, { recursive: true });
    await Deno.mkdir(localDir, { recursive: true });
    remoteCalls.length = 0;
    assertEquals(await makeFn()(21), { doubled: 42 });
    await waitAllWrites();
    assertEquals(innerCalls, 1);
    assertEquals(remoteCalls, ["get"]);

    remoteCalls.length = 0;
    assertEquals(await makeFn()(21), { doubled: 42 });
    assertEquals(innerCalls, 1);
    assertEquals(remoteCalls, []);
  } finally {
    await server.shutdown();
    await Deno.remove(localDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("L1 disk cache honors TTL, supports RMMBR_LOCAL_DIR env fallback, encrypts on disk, and handles parallel atomic writes", async () => {
  resetUnauthorizedTokens();
  const localDir = await Deno.makeTempDir({ prefix: "rmmbr_l1_ttl_" });
  const prevEnv = Deno.env.get("RMMBR_LOCAL_DIR");
  const remoteStore = new Map<string, unknown>();
  let remoteGets = 0;

  const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
    const body = await req.json();
    const k = `${body.params.cacheId}:${body.params.key}`;
    if (body.method === "get") {
      remoteGets += 1;
      return new Response(
        remoteStore.has(k)
          ? JSON.stringify(remoteStore.get(k))
          : JSON.stringify(null),
      );
    }
    if (body.method === "set") {
      remoteStore.set(k, body.params.value);
      return new Response(JSON.stringify({}));
    }
    return new Response("unknown", { status: 400 });
  });
  const url = `http://127.0.0.1:${server.addr.port}`;

  try {
    // 1. TTL expiry on L1 disk (and L0 in-mem)
    let calls = 0;
    const ttlFn = cache({
      cacheId: "ttl-disk",
      localDir,
      ttl: 0.08,
    })((x: string) => {
      calls += 1;
      return Promise.resolve(`${x}:${calls}`);
    });

    assertEquals(await ttlFn("a"), "a:1");
    await waitAllWrites();
    assertEquals(await ttlFn("a"), "a:1");
    assertEquals(calls, 1);

    await new Promise((r) => setTimeout(r, 130));
    assertEquals(await ttlFn("a"), "a:2");
    await waitAllWrites();
    assertEquals(calls, 2);

    // 2. RMMBR_LOCAL_DIR env var fallback + encrypted L1 disk payload
    Deno.env.set("RMMBR_LOCAL_DIR", localDir);
    const encKey = "cddn22Nf1tWB1f5vbJCxl3ix5vCFKxXAcwQbFMtRdV4=";
    const encOpts = {
      cacheId: "env-enc",
      url,
      token: "tok-enc",
      encryptionKey: encKey,
      retryDelaysMs: [5, 10],
    };
    const encFn1 = cache(encOpts)((s: string) =>
      Promise.resolve({ secret: `top-secret-${s}` })
    );
    assertEquals(await encFn1("42"), { secret: "top-secret-42" });
    await waitAllWrites();

    // Verify disk file does NOT contain plaintext secret and has no stray .tmp files
    const entries: string[] = [];
    for await (const e of Deno.readDir(`${localDir}/env-enc`)) {
      entries.push(e.name);
      const raw = await Deno.readTextFile(`${localDir}/env-enc/${e.name}`);
      assertEquals(raw.includes("top-secret-42"), false);
      assertEquals(raw.includes("AES-256-GCM"), true);
    }
    assertEquals(entries.length, 1);
    assertEquals(entries[0].endsWith(".json"), true);

    // Fresh instance reads & decrypts from L1 disk with 0 remote gets
    remoteGets = 0;
    const encFn2 = cache(encOpts)((_s: string) =>
      Promise.reject(new Error("should hit L1"))
    );
    assertEquals(await encFn2("42"), { secret: "top-secret-42" });
    assertEquals(remoteGets, 0);

    // 3. Parallel atomic writes across 20 keys leave zero .tmp files
    const parallelFn = cache({
      cacheId: "parallel-atomic",
      localDir,
    })((n: number) => Promise.resolve(n * 10));
    const parallelResults = await Promise.all(
      Array.from({ length: 20 }, (_, i) => parallelFn(i)),
    );
    await waitAllWrites();
    assertEquals(
      parallelResults,
      Array.from({ length: 20 }, (_, i) => i * 10),
    );
    const files: string[] = [];
    for await (const e of Deno.readDir(`${localDir}/parallel-atomic`)) {
      files.push(e.name);
    }
    assertEquals(files.length, 20);
    assertEquals(files.every((f) => f.endsWith(".json")), true);
  } finally {
    if (prevEnv === undefined) Deno.env.delete("RMMBR_LOCAL_DIR");
    else Deno.env.set("RMMBR_LOCAL_DIR", prevEnv);
    await server.shutdown();
    await Deno.remove(localDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("kvGet/kvSet/kvDel/kvMget use L1 disk cache and batch only L1 misses to remote", async () => {
  resetUnauthorizedTokens();
  const localDir = await Deno.makeTempDir({ prefix: "rmmbr_kv_l1_" });
  const remoteStore = new Map<string, string>();
  const mgetRequests: string[][] = [];

  const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
    const body = await req.json();
    if (body.method === "kv:set") {
      remoteStore.set(
        `${body.params.cacheId}:${body.params.key}`,
        JSON.stringify(body.params.value),
      );
      return new Response(JSON.stringify({}));
    }
    if (body.method === "kv:del") {
      remoteStore.delete(`${body.params.cacheId}:${body.params.key}`);
      return new Response(JSON.stringify(1));
    }
    if (body.method === "kv:get") {
      const val = remoteStore.get(`${body.params.cacheId}:${body.params.key}`);
      return new Response(val ?? JSON.stringify(null));
    }
    if (body.method === "kv:mget") {
      mgetRequests.push(body.params.keys);
      const vals = body.params.keys.map(
        (k: string) => remoteStore.get(`${body.params.cacheId}:${k}`) ?? null,
      );
      return new Response(JSON.stringify(vals));
    }
    return new Response("unknown", { status: 400 });
  });
  const url = `http://127.0.0.1:${server.addr.port}`;

  try {
    const opts = {
      cacheId: "kv-hybrid",
      url,
      token: "tok-kv",
      localDir,
      retryDelaysMs: [5, 10],
    };

    // Seed "a" via kvSet (writes both L1 & L2), seed "b" ONLY on remote L2.
    await kvSet(opts)("a", { v: 1 });
    remoteStore.set("kv-hybrid:b", JSON.stringify({ v: 2 }));

    // kvMget(["a", "b", "missing"]) should only send ["b", "missing"] to remote
    assertEquals(await kvMget(opts)(["a", "b", "missing"]), [
      { v: 1 },
      { v: 2 },
      null,
    ]);
    assertEquals(mgetRequests, [["b", "missing"]]);

    // Now "b" was backfilled to L1 -> kvMget(["a", "b"]) makes ZERO remote calls!
    mgetRequests.length = 0;
    assertEquals(await kvMget(opts)(["a", "b"]), [{ v: 1 }, { v: 2 }]);
    assertEquals(mgetRequests, []);

    // kvDel removes from both L1 and L2
    await kvDel(opts)("a");
    assertEquals(await kvGet(opts)("a"), null);
  } finally {
    await server.shutdown();
    await Deno.remove(localDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("client retries transient 503/429/timeout errors with jitter and does not retry 400/413", async () => {
  resetUnauthorizedTokens();
  let attempt = 0;
  let mode: "503-then-ok" | "429-then-ok" | "timeout-then-ok" | "413-no-retry" =
    "503-then-ok";

  const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
    await req.text();
    attempt += 1;
    if (mode === "503-then-ok") {
      if (attempt <= 2) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify("recovered-503"));
    }
    if (mode === "429-then-ok") {
      if (attempt === 1) return new Response("rate limited", { status: 429 });
      return new Response(JSON.stringify("recovered-429"));
    }
    if (mode === "timeout-then-ok") {
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 150));
        return new Response(JSON.stringify("too-late"));
      }
      return new Response(JSON.stringify("recovered-timeout"));
    }
    return new Response("too large", { status: 413 });
  });
  const url = `http://127.0.0.1:${server.addr.port}`;

  try {
    const baseOpts = {
      cacheId: "retry-test",
      url,
      token: "tok-retry",
      timeoutMs: 60,
      retryDelaysMs: [5, 10],
    };

    // 1. Two 503s then 200 -> succeeds on 3rd attempt
    attempt = 0;
    mode = "503-then-ok";
    assertEquals(await kvGet(baseOpts)("k1"), "recovered-503");
    assertEquals(attempt, 3);

    // 2. One 429 then 200 -> succeeds on 2nd attempt
    attempt = 0;
    mode = "429-then-ok";
    assertEquals(await kvGet(baseOpts)("k2"), "recovered-429");
    assertEquals(attempt, 2);

    // 3. One timeout then 200 -> succeeds on 2nd attempt
    attempt = 0;
    mode = "timeout-then-ok";
    assertEquals(await kvGet(baseOpts)("k3"), "recovered-timeout");
    assertEquals(attempt, 2);

    // 4. 413 Payload Too Large -> must NOT retry (1 attempt only)
    attempt = 0;
    mode = "413-no-retry";
    await kvSet(baseOpts)("k4", "huge");
    assertEquals(attempt, 1);
  } finally {
    await server.shutdown();
  }
});

Deno.test("per-token 401 circuit breaker stops remote calls after first 401, preserves L1 fallback, and isolates other tokens", async () => {
  resetUnauthorizedTokens();
  const localDir = await Deno.makeTempDir({ prefix: "rmmbr_401_cb_" });
  const hitsByToken = new Map<string, number>();

  const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
    await req.text();
    const auth = req.headers.get("Authorization") ?? "";
    hitsByToken.set(auth, (hitsByToken.get(auth) ?? 0) + 1);
    if (auth === "Bearer bad-token") {
      return new Response("Authentication needed", { status: 401 });
    }
    return new Response(JSON.stringify("good-remote-val"));
  });
  const url = `http://127.0.0.1:${server.addr.port}`;

  try {
    let innerCalls = 0;
    const makeBadCached = () =>
      cache({
        cacheId: "cb-test",
        url,
        token: "bad-token",
        localDir,
        retryDelaysMs: [5, 10],
      })((x: string) => {
        innerCalls += 1;
        return Promise.resolve(`computed:${x}`);
      });

    // First call hits server once (401 -> no retry, trips circuit), computes locally, writes L1 disk
    assertEquals(await makeBadCached()("a"), "computed:a");
    await waitAllWrites();
    assertEquals(hitsByToken.get("Bearer bad-token"), 1);
    assertEquals(isTokenUnauthorized(url, "bad-token"), true);
    assertEquals(innerCalls, 1);

    // Second call with fresh instance hits L1 disk with ZERO remote calls
    assertEquals(await makeBadCached()("a"), "computed:a");
    assertEquals(hitsByToken.get("Bearer bad-token"), 1);
    assertEquals(innerCalls, 1);

    // Third call for uncached key skips remote completely (still 1 total hit) and runs inner
    assertEquals(await makeBadCached()("b"), "computed:b");
    await waitAllWrites();
    assertEquals(hitsByToken.get("Bearer bad-token"), 1);
    assertEquals(innerCalls, 2);

    // Other tokens against the same URL are NOT affected by bad-token's circuit breaker
    assertEquals(isTokenUnauthorized(url, "good-token"), false);
    assertEquals(
      await kvGet({
        cacheId: "cb-test",
        url,
        token: "good-token",
        retryDelaysMs: [5, 10],
      })("x"),
      "good-remote-val",
    );
    assertEquals(hitsByToken.get("Bearer good-token"), 1);

    // Resetting circuit breaker allows retrying bad-token
    resetUnauthorizedTokens();
    assertEquals(isTokenUnauthorized(url, "bad-token"), false);
  } finally {
    resetUnauthorizedTokens();
    await server.shutdown();
    await Deno.remove(localDir, { recursive: true }).catch(() => {});
  }
});
