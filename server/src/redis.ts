import { Buffer } from "node:buffer";
import net from "node:net";

const encodeCommand = (args: (string | number)[]): Buffer => {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`, "utf8")];
  for (const arg of args) {
    const b = Buffer.from(String(arg), "utf8");
    parts.push(
      Buffer.from(`$${b.length}\r\n`, "utf8"),
      b,
      Buffer.from("\r\n", "utf8"),
    );
  }
  return Buffer.concat(parts);
};

const parseResp = (
  buf: Buffer,
  offset = 0,
  // deno-lint-ignore no-explicit-any
): { value: any; nextOffset: number } | null => {
  if (offset >= buf.length) return null;
  const lineEnd = buf.indexOf("\r\n", offset);
  if (lineEnd === -1) return null;
  const type = buf[offset];
  const header = buf.subarray(offset + 1, lineEnd).toString("utf8");
  const nextLine = lineEnd + 2;
  if (type === 43) return { value: header, nextOffset: nextLine };
  if (type === 45) return { value: new Error(header), nextOffset: nextLine };
  if (type === 58) return { value: Number(header), nextOffset: nextLine };
  if (type === 36) {
    const len = Number(header);
    if (len === -1) return { value: null, nextOffset: nextLine };
    const end = nextLine + len;
    if (buf.length < end + 2) return null;
    return {
      value: buf.subarray(nextLine, end).toString("utf8"),
      nextOffset: end + 2,
    };
  }
  if (type === 42) {
    const count = Number(header);
    if (count === -1) return { value: null, nextOffset: nextLine };
    // deno-lint-ignore no-explicit-any
    const items: any[] = [];
    let cur = nextLine;
    for (let i = 0; i < count; i++) {
      const parsed = parseResp(buf, cur);
      if (!parsed) return null;
      items.push(parsed.value);
      cur = parsed.nextOffset;
    }
    return { value: items, nextOffset: cur };
  }
  throw new Error(`Unknown RESP byte: ${type}`);
};

const WRITE_CHUNK_BYTES = 16 * 1024;
const REDIS_TIMEOUT_MS = 10_000;

type CloudflareSocket = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close: () => Promise<void>;
};

type CloudflareConnect = (
  address: { hostname: string; port: number },
) => CloudflareSocket;

const getCloudflareConnect = (): CloudflareConnect | null => {
  const fn = (globalThis as { __cf_connect?: unknown }).__cf_connect;
  return typeof fn === "function" ? (fn as CloudflareConnect) : null;
};

const tryParseResponses = (
  buf: Buffer,
  expectedCount: number,
  // deno-lint-ignore no-explicit-any
): { done: true; results: any[] } | { done: false } => {
  // deno-lint-ignore no-explicit-any
  const results: any[] = [];
  let offset = 0;
  while (results.length < expectedCount) {
    const parsed = parseResp(buf, offset);
    if (!parsed) return { done: false };
    if (parsed.value instanceof Error) {
      throw parsed.value;
    }
    results.push(parsed.value);
    offset = parsed.nextOffset;
  }
  return { done: true, results };
};

export const execRedisCloudflare = async (
  connect: CloudflareConnect,
  host: string,
  port: number,
  payload: Buffer,
  expectedCount: number,
  hasPassword: boolean,
  // deno-lint-ignore no-explicit-any
): Promise<any[]> => {
  const socket = connect({ hostname: host, port });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    socket.close().catch(() => {});
  }, REDIS_TIMEOUT_MS);

  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();

  try {
    const writePromise = (async () => {
      for (
        let offset = 0;
        offset < payload.length;
        offset += WRITE_CHUNK_BYTES
      ) {
        const end = Math.min(offset + WRITE_CHUNK_BYTES, payload.length);
        await writer.write(
          new Uint8Array(
            payload.buffer,
            payload.byteOffset + offset,
            end - offset,
          ),
        );
      }
    })();

    const readPromise = (async () => {
      const chunks: Buffer[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (value && value.byteLength > 0) {
          chunks.push(
            Buffer.from(value.buffer, value.byteOffset, value.byteLength),
          );
          const combined = chunks.length === 1
            ? chunks[0]
            : Buffer.concat(chunks);
          const parsed = tryParseResponses(combined, expectedCount);
          if (parsed.done) {
            return hasPassword ? parsed.results.slice(1) : parsed.results;
          }
        }
        if (done) {
          throw new Error(
            timedOut
              ? "Redis connection timed out"
              : "Redis connection closed before completing response",
          );
        }
      }
    })();

    const [, results] = await Promise.all([writePromise, readPromise]);
    return results;
  } catch (err) {
    if (timedOut) {
      throw new Error("Redis connection timed out");
    }
    throw err;
  } finally {
    clearTimeout(timeout);
    reader.cancel().catch(() => {});
    writer.close().catch(() => {});
    socket.close().catch(() => {});
  }
};

const execRedisNodeNet = (
  host: string,
  port: number,
  payload: Buffer,
  expectedCount: number,
  hasPassword: boolean,
  // deno-lint-ignore no-explicit-any
): Promise<any[]> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    let settled = false;
    const finish = (err?: Error, results?: unknown[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      if (err) reject(err);
      else resolve(results ?? []);
    };
    const timeout = setTimeout(() => {
      finish(new Error("Redis connection timed out"));
    }, REDIS_TIMEOUT_MS);

    let recvBuf = Buffer.alloc(0);
    const writeChunks = (offset: number) => {
      let cur = offset;
      while (cur < payload.length && !settled) {
        const end = Math.min(cur + WRITE_CHUNK_BYTES, payload.length);
        const ok = socket.write(payload.subarray(cur, end));
        cur = end;
        if (!ok && cur < payload.length) {
          socket.once("drain", () => writeChunks(cur));
          return;
        }
      }
    };

    socket.on("error", (err) => {
      finish(err);
    });
    socket.on("close", () => {
      finish(new Error("Redis connection closed before completing response"));
    });
    socket.once("connect", () => {
      writeChunks(0);
    });
    socket.on("data", (chunk: Buffer) => {
      recvBuf = Buffer.concat([recvBuf, Buffer.from(chunk)]);
      try {
        const parsed = tryParseResponses(recvBuf, expectedCount);
        if (parsed.done) {
          finish(
            undefined,
            hasPassword ? parsed.results.slice(1) : parsed.results,
          );
        }
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });

export const execRedis = async (
  commands: (string | number)[][],
  // deno-lint-ignore no-explicit-any
): Promise<any[]> => {
  const host = Deno.env.get("REDIS_URL") || "127.0.0.1";
  const port = Number(Deno.env.get("REDIS_PORT") || 6379);
  const password = Deno.env.get("REDIS_PASSWORD");
  const allCommands: (string | number)[][] = [
    ...(password ? [["AUTH", password]] : []),
    ...commands,
  ];
  const expectedCount = allCommands.length;
  const payload = Buffer.concat([
    ...allCommands.map(encodeCommand),
    encodeCommand(["QUIT"]),
  ]);
  const cfConnect = getCloudflareConnect();
  if (cfConnect) {
    return await execRedisCloudflare(
      cfConnect,
      host,
      port,
      payload,
      expectedCount,
      Boolean(password),
    );
  }
  return await execRedisNodeNet(
    host,
    port,
    payload,
    expectedCount,
    Boolean(password),
  );
};

export const execRedisPipeline = (
  commands: (string | number)[][],
  // deno-lint-ignore no-explicit-any
): Promise<any[]> =>
  commands.length === 0 ? Promise.resolve([]) : execRedis(commands);

export const redisClient = {
  pipeline: execRedisPipeline,
  get: (key: string): Promise<string | null> =>
    execRedis([["GET", key]]).then((r) => r[0] ?? null),
  set: (
    key: string,
    value: string,
    opts?: { ex?: number },
  ): Promise<string> =>
    execRedis([
      opts?.ex ? ["SET", key, value, "EX", opts.ex] : ["SET", key, value],
    ]).then((r) => r[0]),
  del: (key: string): Promise<number> =>
    execRedis([["DEL", key]]).then((r) => Number(r[0] ?? 0)),
  mget: (...keys: string[]): Promise<(string | null)[]> =>
    keys.length === 0
      ? Promise.resolve([])
      : execRedis([["MGET", ...keys]]).then((r) => r[0] ?? []),
  lrange: (key: string, start: number, stop: number): Promise<string[]> =>
    execRedis([["LRANGE", key, start, stop]]).then((r) => r[0] ?? []),
  incr: (key: string, ex?: number): Promise<number> =>
    execRedis(ex ? [["INCR", key], ["EXPIRE", key, ex]] : [["INCR", key]]).then(
      (r) => Number(r[0] ?? 0),
    ),
  tx: () => {
    const queued: (string | number)[][] = [];
    return {
      rpush: (key: string, value: string) => {
        queued.push(["RPUSH", key, value]);
      },
      set: (key: string, value: string) => {
        queued.push(["SET", key, value]);
      },
      lrem: (key: string, count: number, value: string) => {
        queued.push(["LREM", key, count, value]);
      },
      del: (key: string) => {
        queued.push(["DEL", key]);
      },
      flush: () =>
        execRedis([["MULTI"], ...queued, ["EXEC"]]).then(
          (r) => r[r.length - 1],
        ),
    };
  },
};
