import { join, resolve } from "@std/path";
import { bufferToHex } from "../hex.ts";
import { extractTopLevelSkeleton } from "./topLevelSkeleton.ts";
import type { GlobExcludeTestMode, GlobPolicy } from "./types.ts";

const textEncoder = new TextEncoder();

export const sha256Bytes = async (bytes: Uint8Array): Promise<string> => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return bufferToHex(digest);
};

export const sha256Text = (text: string): Promise<string> =>
  sha256Bytes(textEncoder.encode(text));

const ignoredWalkDirs = new Set([
  "node_modules",
  ".git",
  "dist",
  ".worktrees",
  ".wrangler",
  ".vite",
  ".test-cache",
]);

const isDotTestFileName = (name: string): boolean =>
  /\.(?:test|spec)\.(?:ts|tsx|js|mjs)$/.test(name);

const isAnyTestFileName = (name: string): boolean =>
  isDotTestFileName(name) || /_test\.(?:ts|tsx|js|mjs)$/.test(name);

export const shouldExcludeByTestMode = (
  name: string,
  mode: GlobExcludeTestMode,
): boolean =>
  mode === "none"
    ? false
    : mode === "dot-only"
    ? isDotTestFileName(name)
    : isAnyTestFileName(name);

const matchesPolicyExtension = (
  name: string,
  extensions: ReadonlyArray<string>,
): boolean => extensions.some((ext) => name.endsWith(ext));

const walkPolicyDir = async (
  repoRoot: string,
  relDir: string,
  policy: GlobPolicy,
): Promise<string[]> => {
  const absDir = join(repoRoot, relDir);
  let entries: Deno.DirEntry[];
  try {
    entries = [];
    for await (const entry of Deno.readDir(absDir)) {
      entries.push(entry);
    }
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map(async (entry) => {
      if (entry.name.startsWith(".") && entry.name !== ".well-known") return [];
      if (ignoredWalkDirs.has(entry.name)) return [];
      const childRel = `${relDir}/${entry.name}`;
      if (entry.isDirectory) {
        return await walkPolicyDir(repoRoot, childRel, policy);
      }
      if (!entry.isFile) return [];
      if (shouldExcludeByTestMode(entry.name, policy.excludeTestMode)) {
        return [];
      }
      if (!matchesPolicyExtension(entry.name, policy.extensions)) return [];
      return [childRel];
    }),
  );
  return nested.flat();
};

const listRootPolicyFiles = async (
  repoRoot: string,
  policy: GlobPolicy,
): Promise<string[]> => {
  if (!policy.includeRootFiles) return [];
  const entries: Deno.DirEntry[] = [];
  for await (const entry of Deno.readDir(repoRoot)) {
    entries.push(entry);
  }
  return entries
    .filter(
      (e) =>
        e.isFile &&
        !shouldExcludeByTestMode(e.name, policy.excludeTestMode) &&
        matchesPolicyExtension(e.name, policy.extensions),
    )
    .map((e) => e.name);
};

const defaultTrackedEnvKeys = new Set([
  "CI",
  "DENO_DEPLOYMENT_ID",
  "DENO_ENV",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "NODE_ENV",
  "PORT",
  "TZ",
]);

const defaultTrackedEnvSuffixes = [
  "_API_KEY",
  "_TOKEN",
  "_SECRET",
  "_PASSWORD",
  "_LOGIN",
  "_USERNAME",
  "_URL",
  "_ENDPOINT",
  "_KEY",
  "_ID",
  "_JSON",
  "_NUMBER",
  "_SID",
  "_SLUG",
  "_TOPIC",
  "_EMAIL",
  "_REGION",
  "_SNAPSHOT",
  "_CODE",
];

const ignoredHostEnvKeys = new Set([
  "COLORTERM",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_NUMBER",
  "GITHUB_JOB",
  "GITHUB_ACTION",
  "GITHUB_ACTOR_ID",
  "GITHUB_REPOSITORY_ID",
  "GITHUB_REPOSITORY_OWNER_ID",
  "GITHUB_API_URL",
  "GITHUB_GRAPHQL_URL",
  "GITHUB_SERVER_URL",
  "GNOME_DESKTOP_SESSION_ID",
  "INVOCATION_ID",
  "JOURNAL_STREAM",
  "LC_ALL",
  "LOGNAME",
  "OLDPWD",
  "PWD",
  "RUNNER_TRACKING_ID",
  "SESSION_MANAGER",
  "SHLVL",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "SYSTEMD_EXEC_PID",
  "TERM",
  "TERM_PROGRAM",
  "TERM_SESSION_ID",
  "TMUX_PANE",
  "USER",
  "VSCODE_IPC_HOOK_CLI",
  "WINDOWID",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_ID",
]);

/** Minimal `.env` parser supporting comments, `export KEY=VAL`, and single/double quotes. */
export const parseDotenvText = (raw: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ")
      ? line.slice("export ".length).trim()
      : line;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    let val = cleaned.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) result[key] = val;
  }
  return result;
};

export const loadEffectiveEnv = async (
  repoRoot: string,
  envFile: string | null,
  loadDefaultEnv: boolean,
): Promise<Record<string, string>> => {
  const baseEnv: Record<string, string> = { ...Deno.env.toObject() };
  const targetEnvPath = envFile
    ? resolve(repoRoot, envFile)
    : loadDefaultEnv
    ? join(repoRoot, ".env")
    : null;

  if (!targetEnvPath) return baseEnv;
  try {
    const raw = await Deno.readTextFile(targetEnvPath);
    const parsed = parseDotenvText(raw);
    for (const [k, v] of Object.entries(parsed)) {
      if (baseEnv[k] === undefined) {
        baseEnv[k] = v;
      }
    }
  } catch {
    if (envFile) {
      throw new Error(`Unable to read --env-file at ${targetEnvPath}`);
    }
  }
  return baseEnv;
};

export const computeEnvFingerprint = async (
  effectiveEnv: Readonly<Record<string, string>>,
  extraTrackedKeys: ReadonlyArray<string> = [],
  extraTrackedSuffixes: ReadonlyArray<string> = [],
): Promise<string> => {
  const explicitKeys = new Set([...defaultTrackedEnvKeys, ...extraTrackedKeys]);
  const suffixes = [...defaultTrackedEnvSuffixes, ...extraTrackedSuffixes];

  const isTracked = (key: string): boolean => {
    if (ignoredHostEnvKeys.has(key)) return false;
    if (key.startsWith("ACTIONS_") || key.startsWith("RUNNER_")) return false;
    if (explicitKeys.has(key)) return true;
    if (key.startsWith("RUN_") || key.startsWith("ALLOW_")) return true;
    return suffixes.some((suffix) => key.endsWith(suffix));
  };

  const keys = Object.keys(effectiveEnv).filter(isTracked).sort();
  const pairs = await Promise.all(
    keys.map(async (key) => {
      const valueHash = await sha256Text(effectiveEnv[key]);
      return `${key}=${valueHash}`;
    }),
  );

  const gacPath = effectiveEnv.GOOGLE_APPLICATION_CREDENTIALS;
  if (gacPath) {
    try {
      const fileHash = await sha256Bytes(await Deno.readFile(gacPath));
      pairs.push(`__GAC_FILE__=${fileHash}`);
    } catch {
      pairs.push("__GAC_FILE__=missing");
    }
  }

  return await sha256Text(pairs.join("\n"));
};

export const computeRuntimeFingerprint = (): Promise<string> =>
  sha256Text(
    JSON.stringify({
      deno: Deno.version.deno,
      v8: Deno.version.v8,
      typescript: Deno.version.typescript,
      os: Deno.build.os,
      arch: Deno.build.arch,
    }),
  );

export type HashContext = {
  repoRoot: string;
  fullFileHash: (repoRelPath: string) => Promise<string | null>;
  topLevelFileHash: (repoRelPath: string) => Promise<string | null>;
  globDigest: (policyId: string) => Promise<string | null>;
  externalPathDigest: (absPath: string) => Promise<string>;
  globalConfigDigest: () => Promise<string>;
};

export const createHashContext = (
  repoRoot: string,
  globPolicies: Readonly<Record<string, GlobPolicy>> = {},
  extraGlobalConfigFiles: ReadonlyArray<string> = [],
): HashContext => {
  const fullCache = new Map<string, Promise<string | null>>();
  const topLevelCache = new Map<string, Promise<string | null>>();
  const globCache = new Map<string, Promise<string | null>>();
  const externalCache = new Map<string, Promise<string>>();
  let globalConfigPromise: Promise<string> | null = null;

  const fullFileHash = (repoRelPath: string): Promise<string | null> => {
    const existing = fullCache.get(repoRelPath);
    if (existing) return existing;
    const promise = (async () => {
      try {
        const bytes = await Deno.readFile(join(repoRoot, repoRelPath));
        return await sha256Bytes(bytes);
      } catch {
        return null;
      }
    })();
    fullCache.set(repoRelPath, promise);
    return promise;
  };

  const topLevelFileHash = (repoRelPath: string): Promise<string | null> => {
    if (
      !repoRelPath.endsWith(".ts") &&
      !repoRelPath.endsWith(".js") &&
      !repoRelPath.endsWith(".mjs")
    ) {
      return fullFileHash(repoRelPath);
    }
    const existing = topLevelCache.get(repoRelPath);
    if (existing) return existing;
    const promise = (async () => {
      try {
        const raw = await Deno.readTextFile(join(repoRoot, repoRelPath));
        const skeleton = extractTopLevelSkeleton(raw);
        return await sha256Text(skeleton);
      } catch {
        return null;
      }
    })();
    topLevelCache.set(repoRelPath, promise);
    return promise;
  };

  const globDigest = (policyId: string): Promise<string | null> => {
    const existing = globCache.get(policyId);
    if (existing) return existing;
    const policy = globPolicies[policyId];
    if (!policy) return Promise.resolve(null);
    const promise = (async () => {
      const rootFiles = await listRootPolicyFiles(repoRoot, policy);
      const dirFiles = (
        await Promise.all(
          policy.roots.map((root) => walkPolicyDir(repoRoot, root, policy)),
        )
      ).flat();
      const allFiles = Array.from(new Set([...rootFiles, ...dirFiles])).sort();
      const hashedLines = await Promise.all(
        allFiles.map(async (relPath) => {
          const digest = await fullFileHash(relPath);
          return `${relPath}:${digest ?? "missing"}`;
        }),
      );
      return await sha256Text(hashedLines.join("\n"));
    })();
    globCache.set(policyId, promise);
    return promise;
  };

  const externalPathDigest = (absPath: string): Promise<string> => {
    const existing = externalCache.get(absPath);
    if (existing) return existing;
    const promise = (async () => {
      try {
        const info = await Deno.stat(absPath);
        if (info.isDirectory) return "dir";
        if (info.isFile) {
          const digest = await sha256Bytes(await Deno.readFile(absPath));
          return `file:${digest}`;
        }
        return "other";
      } catch {
        return "missing";
      }
    })();
    externalCache.set(absPath, promise);
    return promise;
  };

  const globalConfigDigest = (): Promise<string> => {
    if (globalConfigPromise) return globalConfigPromise;
    const configFiles = Array.from(
      new Set(["deno.json", "deno.lock", ...extraGlobalConfigFiles]),
    ).sort();
    globalConfigPromise = (async () => {
      const lines = await Promise.all(
        configFiles.map(async (f) =>
          `${f}:${(await fullFileHash(f)) ?? "missing"}`
        ),
      );
      return await sha256Text(lines.join("\n"));
    })();
    return globalConfigPromise;
  };

  return {
    repoRoot,
    fullFileHash,
    topLevelFileHash,
    globDigest,
    externalPathDigest,
    globalConfigDigest,
  };
};
