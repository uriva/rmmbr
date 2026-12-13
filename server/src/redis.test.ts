import { Buffer } from "node:buffer";
import net from "node:net";
import { assertEquals } from "@std/testing/asserts";
import { execRedis, execRedisCloudflare } from "./redis.ts";

Deno.test("execRedisCloudflare chunks >64KiB writes and parses multi-chunk RESP replies", async () => {
  const bigValue = "a".repeat(200_000);
  const respPayload = Buffer.from(
    `*3\r\n$3\r\nSET\r\n$3\r\nfoo\r\n$${bigValue.length}\r\n${bigValue}\r\n*1\r\n$4\r\nQUIT\r\n`,
    "utf8",
  );

  const writtenChunks: number[] = [];
  let received = Buffer.alloc(0);
  let closed = false;
  let enqueueReply: ((chunk: Uint8Array) => void) | null = null;
  let closeReadable: (() => void) | null = null;

  const mockConnect = () => {
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueueReply = (chunk) => controller.enqueue(chunk);
        closeReadable = () => controller.close();
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        writtenChunks.push(chunk.byteLength);
        received = Buffer.concat([received, Buffer.from(chunk)]);
        if (received.length === respPayload.length && enqueueReply) {
          // Reply with a >64KiB bulk string split across multiple chunks
          const reply = Buffer.from(
            `$${bigValue.length}\r\n${bigValue}\r\n`,
            "utf8",
          );
          for (let i = 0; i < reply.length; i += 10_000) {
            enqueueReply(reply.subarray(i, Math.min(i + 10_000, reply.length)));
          }
          closeReadable?.();
        }
      },
    });
    return {
      readable,
      writable,
      close: () => {
        closed = true;
        return Promise.resolve();
      },
    };
  };

  const results = await execRedisCloudflare(
    mockConnect,
    "127.0.0.1",
    6379,
    respPayload,
    1,
    false,
  );

  assertEquals(results, [bigValue]);
  assertEquals(received.equals(respPayload), true);
  assertEquals(Math.max(...writtenChunks) <= 16 * 1024, true);
  assertEquals(writtenChunks.length > 10, true);
  assertEquals(closed, true);
});

Deno.test("execRedis over node:net handles >64KiB payload round-trip", async () => {
  const bigValue = "z".repeat(150_000);
  let capturedBytes = 0;

  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      capturedBytes = buf.length;
      if (buf.includes("QUIT\r\n")) {
        socket.write("+OK\r\n+OK\r\n");
        socket.end();
      }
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
  Deno.env.set("REDIS_PASSWORD", "test-pass");

  try {
    const res = await execRedis([["SET", "big-key", bigValue, "EX", 30]]);
    assertEquals(res, ["OK"]);
    assertEquals(capturedBytes > bigValue.length, true);
  } finally {
    if (prevUrl === undefined) Deno.env.delete("REDIS_URL");
    else Deno.env.set("REDIS_URL", prevUrl);
    if (prevPort === undefined) Deno.env.delete("REDIS_PORT");
    else Deno.env.set("REDIS_PORT", prevPort);
    if (prevPass === undefined) Deno.env.delete("REDIS_PASSWORD");
    else Deno.env.set("REDIS_PASSWORD", prevPass);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
