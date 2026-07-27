import { existsSync } from "fs";
import { rm, readdir, stat } from "fs/promises";
import { dirname, join, resolve, isAbsolute, sep } from "path";

/**
 * Root used to resolve runtime and data paths.
 * - Packaged `acestep-api`: directory containing the executable.
 * - Dev: project root (parent of `src/`).
 */
export function getResourceRoot(): string {
  if (process.env.ACESTEP_APP_ROOT) {
    return resolve(process.env.ACESTEP_APP_ROOT);
  }
  const exe = process.execPath;
  const base = exe.split(/[/\\]/).pop() ?? "";
  if (base === "acestep-api" || base === "acestep-api.exe") {
    return dirname(exe);
  }
  const here = import.meta.path;
  return resolve(dirname(here), "..");
}

/**
 * Make paths absolute under {@link getResourceRoot} so subprocesses (ace-lm / ace-synth) can open them
 * regardless of `cwd`. Relative `ACESTEP_TMPDIR` request JSON paths were breaking when `cwd` was the job dir.
 */
export function toAbsolutePath(pathOrEmpty: string): string {
  const p = pathOrEmpty.trim();
  if (!p) return p;
  if (isAbsolute(p)) return resolve(p);
  return resolve(getResourceRoot(), p);
}

export function resolveAcestepBinDir(): string {
  const explicit = process.env.ACESTEP_BIN_DIR?.trim();
  if (explicit) return resolve(explicit);
  const root = getResourceRoot();
  const lm = join(root, process.platform === "win32" ? "ace-lm.exe" : "ace-lm");
  if (existsSync(lm)) {
    return root;
  }
  return resolve(root, "acestep-bin");
}

/**
 * If `ACESTEP_MODELS_DIR` / `MODELS_DIR` is set, bare filenames resolve under it;
 * absolute paths and `./` / `../` stay relative to resource root or cwd semantics below.
 */
export function resolveModelFile(pathOrName: string): string {
  const p = pathOrName.trim();
  if (!p) return p;
  if (isAbsolute(p)) return p;
  if (p.startsWith("./") || p.startsWith("../")) {
    return resolve(getResourceRoot(), p);
  }
  const dir =
    process.env.ACESTEP_MODELS_DIR?.trim() ||
    process.env.ACESTEP_MODEL_PATH?.trim() ||
    process.env.MODELS_DIR?.trim() ||
    "";
  if (!dir) return p;
  return join(resolve(dir), p);
}

export function resolveModelMapPaths(map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = resolveModelFile(v);
  }
  return out;
}

/**
 * Resolve reference/source audio path for ace-synth --src-audio.
 * Absolute paths and upload paths (already absolute) stay as-is; relative paths resolve against resource root.
 */
export function resolveReferenceAudioPath(pathOrName: string): string {
  const p = pathOrName.trim();
  if (!p) return p;
  if (isAbsolute(p)) return p;
  return join(resolve(getResourceRoot()), p);
}

/**
 * Returns true when `child` is equal to `parent` or is strictly inside it.
 * Both paths are resolved to absolute form before comparison so relative
 * segments, symlink-safe strings, and double-slashes are all normalized.
 */
export function isPathWithin(child: string, parent: string): boolean {
  const resolvedChild = resolve(child);
  const resolvedParent = resolve(parent);
  return (
    resolvedChild === resolvedParent ||
    resolvedChild.startsWith(resolvedParent + sep)
  );
}

/**
 * Remove `path` only if it lies under `parent` (after resolve). Prevents accidental deletes outside tmp/storage.
 */
export async function removePathIfUnder(path: string, parent: string): Promise<void> {
  const resolved = resolve(path);
  if (!isPathWithin(resolved, resolve(parent))) return;
  await rm(resolved, { recursive: true, force: true }).catch(() => {});
}

/**
 * Remove immediate child directories of `tmpRoot` that are empty (leftover failed /release_task validation).
 * Safe to run at startup; does not recurse into non-empty dirs.
 */
export async function sweepEmptyDirsInTmp(tmpRoot: string): Promise<void> {
  let entries: Array<{ isDirectory(): boolean; name: string }>;
  try {
    entries = await readdir(tmpRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = join(tmpRoot, e.name);
    try {
      const inner = await readdir(full);
      if (inner.length === 0) {
        await rm(full, { recursive: true, force: true }).catch(() => {});
      }
    } catch {
      // ignore
    }
  }
}

/** Remove immediate child directories older than `maxAgeMs`. */
export async function sweepOldChildDirs(root: string, maxAgeMs: number, now = Date.now()): Promise<void> {
  let entries: Array<{ isDirectory(): boolean; name: string }>;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(root, entry.name);
    try {
      const info = await stat(child);
      if (now - info.mtimeMs > maxAgeMs) {
        await removePathIfUnder(child, root);
      }
    } catch {
      // A concurrent request may already have removed the directory.
    }
  }
}
