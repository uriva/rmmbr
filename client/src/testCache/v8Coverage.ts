import { fromFileUrl, join, relative, toFileUrl } from "@std/path";
import type { V8FileCoverageSummary } from "./types.ts";

export type V8CoverageRange = {
  startOffset: number;
  endOffset: number;
  count: number;
};

export type V8FunctionCoverage = {
  functionName: string;
  ranges: V8CoverageRange[];
  isBlockCoverage?: boolean;
};

export type V8ScriptCoverage = {
  scriptId?: string;
  url?: string;
  functions?: V8FunctionCoverage[];
};

const isTopLevelScriptFunction = (fn: V8FunctionCoverage): boolean =>
  fn.functionName === "" &&
  fn.ranges.length > 0 &&
  fn.ranges[0].startOffset === 0;

const hasPositiveExecutionCount = (fn: V8FunctionCoverage): boolean =>
  fn.ranges.some((range) => range.count > 0);

const normalizeRelPath = (relPath: string): string =>
  relPath.replaceAll("\\", "/");

export const repoUrlPrefixFor = (repoRoot: string): string => {
  const url = toFileUrl(repoRoot).href;
  return url.endsWith("/") ? url : `${url}/`;
};

const toRepoRelPath = (
  fileUrl: string,
  repoRoot: string,
  repoPrefix: string,
): string | null => {
  if (!fileUrl.startsWith(repoPrefix)) return null;
  try {
    const absPath = fromFileUrl(fileUrl);
    const rel = normalizeRelPath(relative(repoRoot, absPath));
    if (rel.startsWith("..") || rel.length === 0) return null;
    if (
      rel.startsWith("node_modules/") ||
      rel.startsWith(".worktrees/") ||
      rel.startsWith(".test-cache/")
    ) {
      return null;
    }
    return rel;
  } catch {
    return null;
  }
};

export const parseV8CoverageEntries = (
  entries: ReadonlyArray<V8ScriptCoverage>,
  repoRoot: string,
): V8FileCoverageSummary => {
  const repoPrefix = repoUrlPrefixFor(repoRoot);
  const loadedSet = new Set<string>();
  const executedSet = new Set<string>();

  for (const entry of entries) {
    if (typeof entry.url !== "string" || !Array.isArray(entry.functions)) {
      continue;
    }
    const relPath = toRepoRelPath(entry.url, repoRoot, repoPrefix);
    if (!relPath) continue;

    const anyExecuted = entry.functions.some(hasPositiveExecutionCount);
    if (!anyExecuted) continue;

    loadedSet.add(relPath);

    const hasNonTopLevelExecution = entry.functions.some(
      (fn) => !isTopLevelScriptFunction(fn) && hasPositiveExecutionCount(fn),
    );
    if (hasNonTopLevelExecution) {
      executedSet.add(relPath);
    }
  }

  const loadedFiles = Array.from(loadedSet).sort();
  const executedFiles = Array.from(executedSet).sort();
  const topLevelOnlyFiles = loadedFiles.filter((f) => !executedSet.has(f));

  return {
    loadedFiles,
    executedFiles,
    topLevelOnlyFiles,
    totalCoverageJsonFiles: entries.length,
  };
};

export const collectV8CoverageFromDir = async (
  coverageDir: string,
  repoRoot: string,
): Promise<V8FileCoverageSummary> => {
  const repoPrefix = repoUrlPrefixFor(repoRoot);
  const jsonFileNames: string[] = [];

  for await (const entry of Deno.readDir(coverageDir)) {
    if (entry.isFile && entry.name.endsWith(".json")) {
      jsonFileNames.push(entry.name);
    }
  }

  const parsedEntries: V8ScriptCoverage[] = [];
  const batchSize = 64;

  for (let start = 0; start < jsonFileNames.length; start += batchSize) {
    const slice = jsonFileNames.slice(start, start + batchSize);
    const texts = await Promise.all(
      slice.map((name) => Deno.readTextFile(join(coverageDir, name))),
    );
    for (const raw of texts) {
      // Fast pre-filter skips ~85% of V8 JSON files belonging to npm:/jsr: deps
      if (!raw.includes(repoPrefix)) continue;
      const parsed: V8ScriptCoverage = JSON.parse(raw);
      parsedEntries.push(parsed);
    }
  }

  const summary = parseV8CoverageEntries(parsedEntries, repoRoot);
  return {
    ...summary,
    totalCoverageJsonFiles: jsonFileNames.length,
  };
};
