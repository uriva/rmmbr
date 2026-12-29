import { dirname, join, relative, resolve } from "@std/path";
import type { ExtraStaticDepsExtractor, StaticFileDeps } from "./types.ts";

const newUrlLiteralRegex =
  /new\s+URL\(\s*["'`]([^"'`${}]+)["'`]\s*,\s*import\.meta\.url\s*,?\s*\)/g;

const normalizeRel = (p: string): string => p.replaceAll("\\", "/");

const isRepoFile = async (absPath: string): Promise<boolean> => {
  try {
    const info = await Deno.stat(absPath);
    return info.isFile;
  } catch {
    return false;
  }
};

/**
 * Extracts repo-relative static file dependencies referenced via
 * `new URL("<literal>", import.meta.url)` plus any repo-specific extractor hook.
 */
export const extractStaticFileDepsFromSource = async (
  repoRoot: string,
  sourceRelPath: string,
  sourceText: string,
  extractExtra?: ExtraStaticDepsExtractor,
): Promise<StaticFileDeps> => {
  const repoFiles = new Set<string>();
  const globPolicyIds = new Set<string>();
  const externalPaths = new Set<string>();

  const sourceDir = dirname(join(repoRoot, sourceRelPath));

  const candidatePaths: string[] = [];
  for (const match of sourceText.matchAll(newUrlLiteralRegex)) {
    const literal = match[1];
    if (
      !literal ||
      literal.startsWith("http://") ||
      literal.startsWith("https://")
    ) {
      continue;
    }
    candidatePaths.push(resolve(sourceDir, literal));
  }

  await Promise.all(
    candidatePaths.map(async (absTarget) => {
      const rel = normalizeRel(relative(repoRoot, absTarget));
      if (!rel || rel.startsWith("..")) return;
      if (await isRepoFile(absTarget)) {
        repoFiles.add(rel);
      }
    }),
  );

  if (extractExtra) {
    const extra = await extractExtra({ repoRoot, sourceRelPath, sourceText });
    for (const f of extra.repoFiles ?? []) repoFiles.add(normalizeRel(f));
    for (const id of extra.globPolicyIds ?? []) globPolicyIds.add(id);
    for (const p of extra.externalPaths ?? []) externalPaths.add(p);
  }

  return {
    repoFiles: Array.from(repoFiles).sort(),
    globPolicyIds: Array.from(globPolicyIds).sort(),
    externalPaths: Array.from(externalPaths).sort(),
  };
};

export const collectStaticFileDeps = async (
  repoRoot: string,
  loadedFiles: ReadonlyArray<string>,
  extractExtra?: ExtraStaticDepsExtractor,
): Promise<StaticFileDeps> => {
  const repoFiles = new Set<string>();
  const globPolicyIds = new Set<string>();
  const externalPaths = new Set<string>();

  await Promise.all(
    loadedFiles.map(async (relPath) => {
      let sourceText: string;
      try {
        sourceText = await Deno.readTextFile(join(repoRoot, relPath));
      } catch {
        return;
      }
      const deps = await extractStaticFileDepsFromSource(
        repoRoot,
        relPath,
        sourceText,
        extractExtra,
      );
      for (const f of deps.repoFiles) repoFiles.add(f);
      for (const id of deps.globPolicyIds) globPolicyIds.add(id);
      for (const p of deps.externalPaths) externalPaths.add(p);
    }),
  );

  return {
    repoFiles: Array.from(repoFiles).sort(),
    globPolicyIds: Array.from(globPolicyIds).sort(),
    externalPaths: Array.from(externalPaths).sort(),
  };
};
