import { bufferToHex, hexToBuffer } from "./hex.ts";
import { jsonStringify } from "./stableStringify.ts";
import sjcl from "sjcl";
import { decodeBase64Url as base64UrlDecode } from "@std/encoding/base64url";

const V2_VERSION = 2 as const;
const V2_ALG = "AES-256-GCM" as const;
const V2_IV_BYTES = 12;
const V2_HKDF_INFO = new TextEncoder().encode("rmmbr-aes-256-gcm-v2");
const V2_HKDF_SALT = new Uint8Array(0);
const V2_AAD = new TextEncoder().encode("rmmbr:v2:AES-256-GCM");

// Legacy v1 algorithm (kept for backward-compatible decryption only).
const LEGACY_V1_ALGO = "AES-CBC";

const decodeKeyBytes = (key: string): Uint8Array<ArrayBuffer> => {
  // Normalize standard base64 (+, /) to base64url (-, _) so keys from both
  // `openssl rand -base64 32` and `rmmbr secret` work seamlessly.
  const normalized = key.trim().replaceAll("+", "-").replaceAll("/", "_");
  const decoded = base64UrlDecode(normalized);
  if (decoded.byteLength === 0) {
    throw new Error("Encryption key must not be empty");
  }
  return new Uint8Array(decoded);
};

const getV2Key = async (
  scope: "encrypt" | "decrypt",
  key: string,
): Promise<CryptoKey> => {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    decodeKeyBytes(key),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: V2_HKDF_SALT,
      info: V2_HKDF_INFO,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    [scope],
  );
};

const getLegacyV1Key = (scope: "decrypt", key: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "raw",
    decodeKeyBytes(key),
    LEGACY_V1_ALGO,
    false,
    [scope],
  );

export const sha256 = (x: string): string =>
  sjcl.codec.hex.fromBits(sjcl.hash.sha256.hash(x));

export type EncryptedV2 = {
  v: 2;
  alg: "AES-256-GCM";
  iv: string;
  cipher: string;
};

export type EncryptedV1 = {
  iv: string;
  cipher: string;
};

export type Encrypted = EncryptedV2 | EncryptedV1;

export const isEncrypted = (value: unknown): value is Encrypted => {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.cipher === "string" && typeof record.iv === "string";
};

export const encrypt =
  (key: string) => async (plainText: string): Promise<EncryptedV2> => {
    const iv = crypto.getRandomValues(new Uint8Array(V2_IV_BYTES));
    const cipherBuffer = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: V2_AAD },
      await getV2Key("encrypt", key),
      new TextEncoder().encode(plainText),
    );
    return {
      v: V2_VERSION,
      alg: V2_ALG,
      iv: bufferToHex(iv.buffer),
      cipher: bufferToHex(cipherBuffer),
    };
  };

export const decrypt =
  (key: string) => async (encrypted: Encrypted): Promise<string> => {
    if ("v" in encrypted) {
      if (encrypted.v !== V2_VERSION || encrypted.alg !== V2_ALG) {
        throw new Error(
          `Unsupported encrypted payload format: v=${
            String((encrypted as { v: unknown }).v)
          } alg=${String((encrypted as { alg?: unknown }).alg)}`,
        );
      }
      const iv = hexToBuffer(encrypted.iv);
      if (iv.byteLength !== V2_IV_BYTES) {
        throw new Error(`Invalid AES-256-GCM IV length: ${iv.byteLength}`);
      }
      const plainBuffer = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: V2_AAD },
        await getV2Key("decrypt", key),
        hexToBuffer(encrypted.cipher),
      );
      return new TextDecoder().decode(new Uint8Array(plainBuffer));
    }

    // Legacy v1 fallback: unauthenticated AES-CBC ({ iv, cipher } without `v`).
    // Tracked for removal in https://github.com/uriva/rmmbr/issues/45.
    const plainBuffer = await crypto.subtle.decrypt(
      { name: LEGACY_V1_ALGO, iv: hexToBuffer(encrypted.iv) },
      await getLegacyV1Key("decrypt", key),
      hexToBuffer(encrypted.cipher),
    );
    return new TextDecoder().decode(new Uint8Array(plainBuffer));
  };

// deno-lint-ignore no-explicit-any
export type CustomKeyFn = (..._: any[]) => any;

export const jsonStableStringify = <Args>(x: Args) =>
  jsonStringify(x) as string;

export const inputToCacheKey =
  // deno-lint-ignore no-explicit-any
  <Args extends any[]>(secret: string, customKeyFn: CustomKeyFn | undefined) =>
  (...x: Args): string =>
    sha256(jsonStableStringify(customKeyFn ? customKeyFn(...x) : x) + secret);
