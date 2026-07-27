/** Environment-based API, runtime, model, queue, and storage configuration. */
import { basename, join, resolve } from "path";
import { scanModelsDirectory, type ModelScanResult } from "./modelScan";
import {
  resolveModelFile,
  resolveModelMapPaths,
  resolveAcestepBinDir,
  toAbsolutePath,
} from "./paths";

function parseModelMap(raw: string): Record<string, string> {
  if (!raw.trim()) return {};
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string" && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Re-parsed on each access so env changes in tests are reflected. */
function getModelMapRaw(): Record<string, string> {
  return parseModelMap(process.env.ACESTEP_MODEL_MAP ?? "");
}

function modelsDirRaw(): string {
  return (
    process.env.ACESTEP_MODELS_DIR?.trim() ||
    process.env.ACESTEP_MODEL_PATH?.trim() ||
    process.env.MODELS_DIR?.trim() ||
    ""
  );
}

let scanCacheKey = "";
let scanCache: ModelScanResult = { allGgufs: [] };

function getScan(): ModelScanResult {
  const raw = modelsDirRaw();
  if (!raw) {
    scanCacheKey = "";
    scanCache = { allGgufs: [] };
    return scanCache;
  }
  const key = resolve(raw);
  if (scanCacheKey === key) return scanCache;
  scanCacheKey = key;
  scanCache = scanModelsDirectory(key);
  return scanCache;
}

function joinIfDir(basename: string | undefined): string {
  if (!basename) return "";
  const dir = modelsDirRaw();
  if (!dir) return basename;
  return join(resolve(dir), basename);
}

export const config = {
  host: process.env.ACESTEP_API_HOST ?? "127.0.0.1",
  port: parseInt(process.env.ACESTEP_API_PORT ?? "8001", 10),
  apiKey: process.env.ACESTEP_API_KEY ?? "",

  /** Directory containing the `ace-lm` and `ace-synth` runtime executables. */
  get acestepBinDir() {
    return resolveAcestepBinDir();
  },

  /** LM GGUF: env, else best match in `ACESTEP_MODELS_DIR` (e.g. *5Hz*lm*.gguf). */
  get lmModelPath() {
    const e = process.env.ACESTEP_LM_MODEL ?? process.env.ACESTEP_LM_MODEL_PATH ?? "";
    if (e.trim()) return resolveModelFile(e);
    return joinIfDir(getScan().lm);
  },

  /** Installed LM GGUF basenames advertised by `/v1/models`. */
  get lmModelsList(): string[] {
    const explicit = this.lmModelPath?.trim();
    const scanned = getScan().lmModels ?? [];
    return [...new Set([
      ...(explicit ? [basename(explicit)] : []),
      ...scanned,
    ])].sort();
  },

  /**
   * Env `ACESTEP_MODEL_MAP` wins; then autofill `acestep-v15-base` / `acestep-v15-turbo` / `acestep-v15-turbo-shift3`
   * from scanned basenames.
   */
  get modelMap(): Record<string, string> {
    const envMap = resolveModelMapPaths(getModelMapRaw());
    const dir = modelsDirRaw();
    if (!dir) return envMap;
    const abs = resolve(dir);
    const s = getScan();
    const out: Record<string, string> = { ...envMap };
    const add = (logical: string, basename: string | undefined) => {
      if (!basename || out[logical]) return;
      out[logical] = join(abs, basename);
    };
    add("acestep-v15-base", s.ditBase);
    add("acestep-v15-sft", s.ditSft);
    add("acestep-v15-turbo", s.ditTurbo);
    add("acestep-v15-turbo-shift3", s.ditTurboShift3);
    return out;
  },

  get modelsDir() {
    return modelsDirRaw();
  },

  mp3Bitrate: parseInt(process.env.ACESTEP_MP3_BITRATE ?? "128", 10),

  get loraPath() {
    const p = process.env.ACESTEP_LORA?.trim() ?? "";
    return p ? resolveModelFile(p) : "";
  },
  loraScale: parseFloat(process.env.ACESTEP_LORA_SCALE ?? "1.0"),

  vaeChunk: process.env.ACESTEP_VAE_CHUNK?.trim() ?? "",
  vaeOverlap: process.env.ACESTEP_VAE_OVERLAP?.trim() ?? "",

  /** Always absolute — ace-synth is spawned with `cwd` = job dir; relative JSON paths must not depend on cwd. */
  get audioStorageDir() {
    return toAbsolutePath(process.env.ACESTEP_AUDIO_STORAGE ?? "./storage/audio");
  },
  get tmpDir() {
    return toAbsolutePath(process.env.ACESTEP_TMPDIR ?? "./storage/tmp");
  },
  queueMaxSize: parseInt(process.env.ACESTEP_QUEUE_MAXSIZE ?? "200", 10),
  queueWorkers: parseInt(process.env.ACESTEP_QUEUE_WORKERS ?? process.env.ACESTEP_API_WORKERS ?? "1", 10),

  /**
   * List of available model names shown by GET /v1/models.
   * Uses merged env map + scan logical names, then raw `.gguf` scan, with optional `ACESTEP_MODELS` filter.
   */
  get modelsList(): string[] {
    const filterRaw = process.env.ACESTEP_MODELS?.trim();
    const allowed = filterRaw ? new Set(filterRaw.split(",").map((s) => s.trim()).filter(Boolean)) : null;

    const mm = this.modelMap;
    const keys = Object.keys(mm).filter((k) => mm[k]?.trim());
    if (keys.length > 0) {
      const representedFiles = new Set(
        Object.values(mm).filter(Boolean).map((path) => basename(path).toLowerCase()),
      );
      const additionalFiles = (getScan().ditModels ?? [])
        .filter((name) => !representedFiles.has(name.toLowerCase()));
      const sorted = [...new Set([...keys, ...additionalFiles])].sort();
      return allowed ? sorted.filter((k) => allowed.has(k)) : sorted;
    }

    const dir = this.modelsDir;
    if (dir) {
      const scanned = getScan().ditModels ?? [];
      if (scanned.length > 0) {
        return allowed ? scanned.filter((n) => allowed.has(n)) : scanned;
      }
    }

    if (allowed) return [...allowed];
    return ["acestep-v15-base", "acestep-v15-turbo"];
  },

  /**
   * Model name → resolved file path map derived from scanning `modelsDir`.
   * Used by `resolveSynthModelName` so per-request `model` accepts discovered filenames.
   * Only populated when `ACESTEP_MODEL_MAP` is not set.
   */
  get scannedModelMap(): Record<string, string> {
    if (Object.keys(getModelMapRaw()).length > 0) return {};
    const dir = this.modelsDir;
    if (!dir) return {};
    const files = getScan().ditModels ?? [];
    const out: Record<string, string> = {};
    for (const f of files) {
      out[f] = resolveModelFile(f);
    }
    return out;
  },

  /**
   * Default model name when no `model` is specified (lego-safe when base is available).
   */
  get defaultModel(): string {
    const explicit = process.env.ACESTEP_DEFAULT_MODEL?.trim();
    if (explicit) return explicit;
    const mm = this.modelMap;
    if (mm["acestep-v15-base"]?.trim()) return "acestep-v15-base";
    if (mm["acestep-v15-sft"]?.trim()) return "acestep-v15-sft";
    if (mm["acestep-v15-turbo"]?.trim()) return "acestep-v15-turbo";
    const envKeys = Object.keys(getModelMapRaw());
    if (envKeys.length > 0) return envKeys[0]!;
    const dir = this.modelsDir;
    if (dir) {
      const scanned = getScan().ditModels ?? [];
      const preferred = scanned.find((f) => /v15-base/i.test(f)) ??
        scanned.find((f) => /v15.*sft/i.test(f) && !/turbo/i.test(f)) ??
        scanned.find((f) => /v15-turbo/i.test(f));
      if (preferred) return preferred;
      if (scanned.length > 0) return scanned[0]!;
    }
    return "acestep-v15-base";
  },

  /** Resolved path for source tasks that require a base or SFT DiT. */
  get legoDitPath() {
    const m = config.modelMap["acestep-v15-base"];
    if (m?.trim()) return m;
    return joinIfDir(getScan().ditBase ?? getScan().ditSft);
  },

  avgJobWindow: parseInt(process.env.ACESTEP_AVG_WINDOW ?? "50", 10),
  avgJobSecondsDefault: parseFloat(process.env.ACESTEP_AVG_JOB_SECONDS ?? "5.0"),
};

/** Lines to print at startup (model autodetect + effective paths). */
export function describeModelAutoconfig(): string[] {
  const raw = modelsDirRaw();
  if (!raw) {
    return ["  Model autoconfig: ACESTEP_MODELS_DIR not set (set it to enable scanning)"];
  }
  const abs = resolve(raw);
  const s = getScan();
  const lines: string[] = [`  Model scan directory: ${abs}`];
  lines.push(`    LM (5Hz):           ${s.lm ?? "— (set ACESTEP_LM_MODEL if missing)"}`);
  lines.push(`    Embedding:          ${s.embedding ?? "—"}`);
  lines.push(`    VAE:                ${s.vae ?? "—"}`);
  lines.push(`    DiT base:           ${s.ditBase ?? "—"}`);
  lines.push(`    DiT SFT:            ${s.ditSft ?? "—"}`);
  lines.push(`    DiT turbo:          ${s.ditTurbo ?? "—"}`);
  lines.push(`    DiT turbo + shift:  ${s.ditTurboShift3 ?? "—"}`);
  lines.push(`    Default logical model: ${config.defaultModel} (override: ACESTEP_DEFAULT_MODEL)`);
  return lines;
}
