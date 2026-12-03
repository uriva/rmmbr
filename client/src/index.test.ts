import {
  cache,
  type CacheParams,
  type Func,
  kvDel,
  kvGet,
  kvMget,
  kvSet,
  waitAllWrites,
} from "./index.ts";

import { assertEquals } from "@std/testing/asserts";
import { config } from "dotenv";
import { connect } from "redis";

const sleep = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

const testCache = async (
  instanceSpecificCache: boolean,
  expiresAfter2Seconds: boolean,
  cacheParams: CacheParams,
) => {
  let i = 0;
  // deno-lint-ignore no-explicit-any
  for (const innerLogic of [(x: any) => ({ result: x }), (x: any) => x]) {
    await testCacheHelper(
      { ...cacheParams, cacheId: cacheParams.cacheId + i },
      innerLogic,
      expiresAfter2Seconds,
      instanceSpecificCache,
    );
    i++;
  }
};

const testCacheHelper = async (
  cacheParams: CacheParams,
  // deno-lint-ignore no-explicit-any
  innerLogic: (x: any) => any,
  expiresAfter2Seconds: boolean,
  instanceSpecificCache: boolean,
) => {
  const cacher = cache(cacheParams);
  let nCalled = 0;
  const f = (x: number) => {
    nCalled++;
    return Promise.resolve(innerLogic(x));
  };
  const fCached = cacher(f);
  assertEquals(await fCached(3), innerLogic(3));
  await waitAllWrites();
  const results = [];
  const inputs = [3, 3, 2, 1];
  for (const n of inputs) {
    results.push(await fCached(n));
    await waitAllWrites();
  }
  assertEquals(results, inputs.map(innerLogic));
  assertEquals(await cacher(f)(3), innerLogic(3));
  await waitAllWrites();
  assertEquals(nCalled, instanceSpecificCache ? 4 : 3);
  nCalled = 0;
  await sleep(2);
  assertEquals(await fCached(3), innerLogic(3));
  await waitAllWrites();
  assertEquals(nCalled, expiresAfter2Seconds ? 1 : 0);
};

const testVariadic = async (cacher: <F extends Func>(f: F) => F) => {
  const f2 = (x: number, y: string) => Promise.resolve(x.toString() + y);
  const f3 = (x: number, y: string, z: boolean) =>
    Promise.resolve(x.toString().concat(y, z ? "✅" : "❌"));
  const f2Cached = cacher(f2);
  const f3Cached = cacher(f3);
  assertEquals(await f2Cached(2, " params"), "2 params");
  await waitAllWrites();
  assertEquals(await f3Cached(3, " params ", true), "3 params ✅");
  await waitAllWrites();
};

Deno.test("local cache", () => testCache(false, false, { cacheId: "some-id" }));

Deno.test("custom key function", async () => {
  let nCalled = 0;
  const f = cache({
    cacheId: "some id",
    customKeyFn: (x, _) => x % 2 === 0,
  })((x: number, _: number) => {
    nCalled++;
    return Promise.resolve(x);
  });
  await f(1, 1);
  await waitAllWrites();
  await f(1, 1); // should not cause a call
  assertEquals(nCalled, 1);
  await f(3, 1); // should also not cause a call
  assertEquals(nCalled, 1);
  await f(2, 1);
  assertEquals(nCalled, 2);
  await waitAllWrites();
});

const cleanRedis = async () => {
  const { REDIS_PASSWORD, REDIS_URL, REDIS_PORT } = config();
  const redisClient = await connect({
    password: REDIS_PASSWORD,
    hostname: REDIS_URL,
    port: REDIS_PORT,
  });
  await redisClient.flushall();
  await redisClient.set("api-token:some-token", "testing|my-uid");
  await redisClient.quit();
};

const mockBackendUrl = "http://localhost:" + config().PORT;

Deno.test("remote cache", async () => {
  await cleanRedis();
  return testCache(
    false,
    false,
    {
      token: "some-token",
      cacheId: "some name for the cache",
      url: mockBackendUrl,
    },
  );
});

Deno.test("remote cache encryption", async () => {
  await cleanRedis();
  return testCache(
    false,
    false,
    {
      url: mockBackendUrl,
      token: "some-token",
      cacheId: "some name for the cache",
      encryptionKey: "cddn22Nf1tWB1f5vbJCxl3ix5vCFKxXAcwQbFMtRdV4=",
    },
  );
});

Deno.test("remote cache timeout", async () => {
  await cleanRedis();
  return testCache(
    false,
    true,
    {
      url: mockBackendUrl,
      token: "some-token",
      cacheId: "some name for the cache",
      ttl: 1,
    },
  );
});

Deno.test("local variadic cache", () =>
  testVariadic(cache({ cacheId: "some-id" })));

Deno.test("remote variadic cache", async () => {
  await cleanRedis();
  return testVariadic(
    cache({
      token: "some-token",
      cacheId: "some name for the cache",
      url: mockBackendUrl,
    }),
  );
});

Deno.test("remote kv get/set/del", async () => {
  await cleanRedis();
  const store = {
    cacheId: "kv-test",
    url: mockBackendUrl,
    token: "some-token",
  };
  await kvSet(store)("key1", { foo: "bar", num: 42 });
  const value = await kvGet(store)("key1");
  assertEquals(value, { foo: "bar", num: 42 });

  await kvDel(store)("key1");
  const afterDel = await kvGet(store)("key1");
  assertEquals(afterDel, null);
});

Deno.test("remote kv mget", async () => {
  await cleanRedis();
  const store = {
    cacheId: "kv-mget-test",
    url: mockBackendUrl,
    token: "some-token",
  };
  await kvSet(store)("a", 1);
  await kvSet(store)("b", 2);
  const values = await kvMget(store)(["a", "b", "missing"]);
  assertEquals(values, [1, 2, null]);
});

Deno.test("remote cache falls back to inner function when backend read times out", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal) {
        signal.addEventListener("abort", () => {
          reject(
            new DOMException("The signal has been aborted", "TimeoutError"),
          );
        });
      }
      // Never resolve on its own, relies on AbortSignal timeout
    });

  let innerCalls = 0;
  const slowCache = cache({
    cacheId: "timeout-test",
    url: "https://mock.rmmbr.net",
    token: "some-token",
    timeoutMs: 50,
  });

  const fn = slowCache((x: number) => {
    innerCalls++;
    return Promise.resolve(x * 2);
  });

  try {
    const result = await fn(5);
    assertEquals(result, 10);
    assertEquals(innerCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("remote cache falls back to inner function when backend returns 503", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("503: Service Unavailable (DEPLOYMENT_TIMED_OUT)", {
        status: 503,
      }),
    );

  let innerCalls = 0;
  const failingCache = cache({
    cacheId: "503-test",
    url: "https://mock.rmmbr.net",
    token: "some-token",
  });

  const fn = failingCache((x: number) => {
    innerCalls++;
    return Promise.resolve(x * 3);
  });

  try {
    const result = await fn(4);
    assertEquals(result, 12);
    assertEquals(innerCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("remote kv get returns null on timeout or 503 failure", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("503: Service Unavailable", {
        status: 503,
      }),
    );

  try {
    const val = await kvGet({
      cacheId: "kv-get-timeout-test",
      url: "https://mock.rmmbr.net",
      token: "some-token",
    })("some-key");
    assertEquals(val, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("remote kv mget returns misses when backend response fails", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response("503: Service Unavailable (DEPLOYMENT_TIMED_OUT)", {
        status: 503,
      }),
    );

  try {
    assertEquals(
      await kvMget({
        cacheId: "kv-mget-failure-test",
        url: mockBackendUrl,
        token: "some-token",
      })(["a", "b"]),
      [null, null],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("remote kv encryption", async () => {
  await cleanRedis();
  const store = {
    cacheId: "kv-enc-test",
    url: mockBackendUrl,
    token: "some-token",
    encryptionKey: "cddn22Nf1tWB1f5vbJCxl3ix5vCFKxXAcwQbFMtRdV4=",
  };
  await kvSet(store)("secret", { password: "hunter2" });
  const value = await kvGet(store)("secret");
  assertEquals(value, { password: "hunter2" });

  // Verify raw value is encrypted
  const raw = await fetch(mockBackendUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer some-token",
    },
    body: JSON.stringify({
      method: "kv:get",
      params: { cacheId: "kv-enc-test", key: "secret" },
    }),
  }).then((x) => x.json());
  assertEquals(typeof raw, "object");
  assertEquals(raw.v, 2);
  assertEquals(raw.alg, "AES-256-GCM");
  assertEquals("cipher" in raw, true);
  assertEquals("iv" in raw, true);
});
