import { Buffer } from "node:buffer";
import net from "node:net";
import { assertEquals } from "@std/testing/asserts";
import {
  type ApiAuthContext,
  makeCachedApiTokenVerifier,
  resetServerPlanCache,
  rootHandler,
} from "./index.ts";

Deno.test("makeCachedApiTokenVerifier caches valid auth contexts and never pins null failures", async () => {
  let calls = 0;
  let shouldSucceed = false;

  const cachedVerifier = makeCachedApiTokenVerifier((token) => {
    calls += 1;
    if (!shouldSucceed) return Promise.resolve(null);
    return Promise.resolve({ uid: `user-${token}`, legacy: false });
  }, 300);

  // 1. Transient failure returns null and must NOT be cached
  assertEquals(await cachedVerifier("tok-1"), null);
  assertEquals(await cachedVerifier("tok-1"), null);
  assertEquals(calls, 2);

  // 2. Once backend recovers, next lookup succeeds immediately and IS cached
  shouldSucceed = true;
  const auth1 = await cachedVerifier("tok-1");
  const auth2 = await cachedVerifier("tok-1");
  assertEquals(auth1, { uid: "user-tok-1", legacy: false });
  assertEquals(auth2, { uid: "user-tok-1", legacy: false });
  assertEquals(calls, 3);
});

const parseRespCommands = (raw: string): string[][] => {
  const lines = raw.split("\r\n");
  const cmds: string[][] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line || !line.startsWith("*")) {
      i += 1;
      continue;
    }
    const argCount = Number(line.slice(1));
    i += 1;
    const args: string[] = [];
    for (let a = 0; a < argCount; a += 1) {
      // Skip $<len>
      i += 1;
      args.push(lines[i] ?? "");
      i += 1;
    }
    cmds.push(args);
  }
  return cmds;
};

const encodeBulk = (val: string | null): string =>
  val === null ? "$-1\r\n" : `$${Buffer.byteLength(val, "utf8")}\r\n${val}\r\n`;

const withMockRedis = async (
  initialData: Record<string, string>,
  fn: (stats: {
    connectionCount: number;
    batches: string[][][];
    store: Map<string, string>;
  }) => Promise<void>,
) => {
  const store = new Map<string, string>(Object.entries(initialData));
  const stats = {
    connectionCount: 0,
    batches: [] as string[][][],
    store,
  };

  const server = net.createServer((socket) => {
    stats.connectionCount += 1;
    let buf = "";
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      if (!buf.includes("QUIT\r\n")) return;
      const cmds = parseRespCommands(buf);
      const nonQuit = cmds.filter((c) => c[0]?.toUpperCase() !== "QUIT");
      stats.batches.push(nonQuit);

      let reply = "";
      for (const cmd of nonQuit) {
        const op = cmd[0]?.toUpperCase();
        if (op === "GET") {
          reply += encodeBulk(store.get(cmd[1]) ?? null);
        } else if (op === "MGET") {
          const keys = cmd.slice(1);
          reply += `*${keys.length}\r\n` +
            keys.map((k) => encodeBulk(store.get(k) ?? null)).join("");
        } else if (op === "SET") {
          store.set(cmd[1], cmd[2]);
          reply += "+OK\r\n";
        } else if (op === "DEL") {
          const deleted = store.delete(cmd[1]) ? 1 : 0;
          reply += `:${deleted}\r\n`;
        } else if (op === "INCR") {
          const next = Number(store.get(cmd[1]) ?? "0") + 1;
          store.set(cmd[1], String(next));
          reply += `:${next}\r\n`;
        } else if (op === "EXPIRE") {
          reply += ":1\r\n";
        } else {
          reply += "+OK\r\n";
        }
      }
      socket.write(reply);
      socket.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  const prevUrl = Deno.env.get("REDIS_URL");
  const prevPort = Deno.env.get("REDIS_PORT");
  const prevPass = Deno.env.get("REDIS_PASSWORD");
  Deno.env.set("REDIS_URL", "127.0.0.1");
  Deno.env.set("REDIS_PORT", String(port));
  Deno.env.delete("REDIS_PASSWORD");
  resetServerPlanCache();

  try {
    await fn(stats);
  } finally {
    resetServerPlanCache();
    if (prevUrl === undefined) Deno.env.delete("REDIS_URL");
    else Deno.env.set("REDIS_URL", prevUrl);
    if (prevPort === undefined) Deno.env.delete("REDIS_PORT");
    else Deno.env.set("REDIS_PORT", prevPort);
    if (prevPass === undefined) Deno.env.delete("REDIS_PASSWORD");
    else Deno.env.set("REDIS_PASSWORD", prevPass);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
};

const postRoot = (body: unknown, auth: ApiAuthContext) =>
  rootHandler(
    new Request("https://rmmbr.net/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    auth,
  );

Deno.test("rootHandler pipelines non-legacy get/kv:mget and unlimited writes onto 1 TCP connection and enforces 413/429", async () => {
  const month = new Date().toISOString().slice(0, 7);
  await withMockRedis(
    {
      "plan:u-unlimited": "unlimited",
      "u-unlimited:cid:k1": JSON.stringify({ ok: true }),
      "u-unlimited:cid:k2": JSON.stringify({ ok: 2 }),
      "plan:u-free": "free",
      [`usage:u-free:${month}`]: "10000",
    },
    async (stats) => {
      const unlimitedAuth: ApiAuthContext = {
        uid: "u-unlimited",
        legacy: false,
      };

      // 1. Non-legacy GET runs plan + usage + GET in 1 single TCP connection!
      const getRes = await postRoot(
        { method: "get", params: { cacheId: "cid", key: "k1" } },
        unlimitedAuth,
      );
      assertEquals(getRes.status, 200);
      assertEquals(await getRes.json(), { ok: true });
      assertEquals(stats.connectionCount, 1);
      assertEquals(
        stats.batches[0].map((c) => c[0]),
        ["GET", "INCR", "EXPIRE", "GET"],
      );

      // 2. Non-legacy kv:mget runs in 1 single TCP connection!
      const mgetRes = await postRoot(
        { method: "kv:mget", params: { cacheId: "cid", keys: ["k1", "k2"] } },
        unlimitedAuth,
      );
      assertEquals(mgetRes.status, 200);
      assertEquals(await mgetRes.json(), [
        JSON.stringify({ ok: true }),
        JSON.stringify({ ok: 2 }),
      ]);
      assertEquals(stats.connectionCount, 2);
      assertEquals(
        stats.batches[1].map((c) => c[0]),
        ["GET", "INCR", "EXPIRE", "MGET"],
      );

      // 3. Unlimited plan SET (plan now cached in-mem) runs INCR + EXPIRE + SET in 1 TCP connection!
      const setRes = await postRoot(
        {
          method: "set",
          params: { cacheId: "cid", key: "k3", value: { v: 3 }, ttl: 60 },
        },
        unlimitedAuth,
      );
      assertEquals(setRes.status, 200);
      assertEquals(stats.connectionCount, 3);
      assertEquals(
        stats.batches[2].map((c) => c[0]),
        ["INCR", "EXPIRE", "SET"],
      );
      assertEquals(
        stats.store.get("u-unlimited:cid:k3"),
        JSON.stringify({ v: 3 }),
      );

      // 4. Free user over monthly limit (10,001 > 10,000) receives 429 on 1 TCP connection
      const freeAuth: ApiAuthContext = { uid: "u-free", legacy: false };
      const limitRes = await postRoot(
        { method: "get", params: { cacheId: "cid", key: "k1" } },
        freeAuth,
      );
      assertEquals(limitRes.status, 429);
      assertEquals(stats.connectionCount, 4);

      // 5. Free user oversized entry (>64 KiB) rejected with 413 BEFORE touching Redis!
      const beforeConns = stats.connectionCount;
      const oversizedRes = await postRoot(
        {
          method: "set",
          params: { cacheId: "cid", key: "big", value: "x".repeat(70_000) },
        },
        freeAuth,
      );
      assertEquals(oversizedRes.status, 413);
      assertEquals(stats.connectionCount, beforeConns);
      assertEquals(stats.store.has("u-free:cid:big"), false);
    },
  );
});
