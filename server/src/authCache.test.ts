import { assertEquals, assertRejects } from "@std/testing/asserts";
import { createValueTtlCache } from "./index.ts";

Deno.test("createValueTtlCache does not poison later calls when an earlier call hangs", async () => {
  let calls = 0;
  let resolveHanging: ((v: string | null) => void) | undefined;
  const cached = createValueTtlCache(
    (key: string) => {
      calls++;
      if (calls === 1) {
        return new Promise<string | null>((resolve) => {
          resolveHanging = resolve;
        });
      }
      return Promise.resolve(`uid:${key}:${calls}`);
    },
    { ttlMs: 60_000 },
  );

  // Simulate request A starting verification and never settling in a later request.
  const firstCall = cached("tok-1");
  // Request B arrives while request A's promise is still pending: must run independently.
  const secondResult = await cached("tok-1");
  assertEquals(secondResult, "uid:tok-1:2");
  assertEquals(calls, 2);

  // Subsequent request hits the cached value from request B without invoking fn again.
  const thirdResult = await cached("tok-1");
  assertEquals(thirdResult, "uid:tok-1:2");
  assertEquals(calls, 2);

  // Clean up dangling test promise cleanly.
  resolveHanging?.(null);
  await firstCall;
});

Deno.test("createValueTtlCache honors ttlMs expiration and skips caching null or rejections", async () => {
  let clockMs = 1_000;
  let calls = 0;
  const cached = createValueTtlCache(
    (key: string) => {
      calls++;
      if (key === "null-tok") return Promise.resolve(null);
      if (key === "err-tok" && calls === 3) {
        return Promise.reject(new Error("transient"));
      }
      return Promise.resolve(`uid:${calls}`);
    },
    { ttlMs: 5_000, now: () => clockMs },
  );

  // null is never cached
  assertEquals(await cached("null-tok"), null);
  assertEquals(await cached("null-tok"), null);
  assertEquals(calls, 2);

  // rejections are never cached and do not block subsequent calls
  await assertRejects(() => cached("err-tok"), Error, "transient");
  // Now call succeeds (calls === 4) and caches
  clockMs += 1_000;
  assertEquals(await cached("err-tok"), "uid:4");
  assertEquals(await cached("err-tok"), "uid:4");
  assertEquals(calls, 4);

  // Expires once past ttlMs
  clockMs += 5_001;
  assertEquals(await cached("err-tok"), "uid:5");
  assertEquals(calls, 5);
});

Deno.test("createValueTtlCache evicts least-recently-used keys past maxKeys", async () => {
  let clockMs = 10_000;
  let calls = 0;
  const cached = createValueTtlCache(
    (key: string) => {
      calls++;
      return Promise.resolve(`uid:${key}:${calls}`);
    },
    { ttlMs: 60_000, maxKeys: 2, now: () => clockMs },
  );

  assertEquals(await cached("k1"), "uid:k1:1");
  clockMs += 10;
  assertEquals(await cached("k2"), "uid:k2:2");
  clockMs += 10;
  // Touch k1 so k2 becomes least-recently-used
  assertEquals(await cached("k1"), "uid:k1:1");
  assertEquals(calls, 2);

  // Adding k3 evicts k2
  clockMs += 10;
  assertEquals(await cached("k3"), "uid:k3:3");
  assertEquals(await cached("k1"), "uid:k1:1");
  assertEquals(calls, 3);

  // k2 must recompute
  assertEquals(await cached("k2"), "uid:k2:4");
  assertEquals(calls, 4);
});
