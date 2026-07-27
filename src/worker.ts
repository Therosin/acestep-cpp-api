import { randomUUID } from "crypto";
import { mkdir, writeFile, rename, readdir, readFile } from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { config } from "./config";
import * as store from "./store";
import { mergeMetadata } from "./normalize";
import { parseFormBoolean } from "./parseBool";
import { INTERNAL_LM_ENABLED_FIELD } from "./modelState";
import { resolveModelFile, resolveReferenceAudioPath, toAbsolutePath, isPathWithin, removePathIfUnder } from "./paths";
import {
  type AceRequest,
  type AceRequestModelSelection,
  type AceStep15Request,
  validateAceRequest,
} from "./aceRequest";

const activeProcesses = new Map<string, ReturnType<typeof Bun.spawn>>();
const cancelledTasks = new Set<string>();

export function cancelPipeline(taskId: string): boolean {
  cancelledTasks.add(taskId);
  const proc = activeProcesses.get(taskId);
  if (proc) {
    try {
      proc.kill();
    } catch {
      // The process may have exited between lookup and kill.
    }
  }
  return proc != null;
}

function throwIfCancelled(taskId: string): void {
  if (cancelledTasks.has(taskId)) throw new Error("Cancelled");
}

function wantsAceLm(body: Record<string, unknown>, audioCodes: string): boolean {
  if (audioCodes.trim()) return false;
  if (
    parseFormBoolean(body.thinking, false) ||
    parseFormBoolean(body.use_format ?? body.useFormat ?? body.format, false) ||
    parseFormBoolean(body.sample_mode ?? body.sampleMode, false)
  ) {
    return true;
  }
  const taskType = String(body.task_type ?? body.taskType ?? "text2music").toLowerCase();
  return taskType === "lego" || taskType === "complete";
}

/** Whether this submission needs ace-lm, based only on public request fields. */
export function requestNeedsAceLm(body: Record<string, unknown>): boolean {
  const raw = body.audio_code_string ?? body.audioCodeString;
  const audioCodes = Array.isArray(raw) ? raw.map(String).join(",") : String(raw ?? "");
  return wantsAceLm(body, audioCodes);
}

/** API body (snake_case / camelCase) -> acestep.cpp request JSON. */
export function apiToRequestJson(
  body: AceStep15Request,
  selection: AceRequestModelSelection = {},
): AceRequest {
  const str = (v: unknown) => (v == null ? "" : String(v));
  const trim = (v: unknown) => str(v).trim();
  const num = (v: unknown, def: number) => (v == null || v === "" ? def : Number(v));
  /** FormData / JSON may send `prompt: ""`; prefer a populated caption alias. */
  const prompt = trim(body.prompt) || trim(body.caption);
  const lyrics = str(body.lyrics ?? "");
  const taskType = str(body.task_type ?? body.taskType ?? "text2music").toLowerCase();
  /** Official base-model defaults for lego; other models auto-resolve zero values. */
  const legoJsonDefaults = taskType === "lego";
  const defaultInference = legoJsonDefaults ? 50 : 0;
  const defaultGuidance = legoJsonDefaults ? 1.0 : 0;
  const defaultShift = legoJsonDefaults ? 1.0 : 0;
  const sampleMode = parseFormBoolean(body.sample_mode ?? body.sampleMode, false);
  const batchSize = Math.min(8, Math.max(1, num(body.batch_size ?? body.batchSize, 2)));
  const seed = num(body.seed, -1);
  /** Default on; multipart `"false"` must not stay truthy. */
  const useRandomSeed =
    parseFormBoolean(body.use_random_seed, true) && parseFormBoolean(body.useRandomSeed, true);

  let audioCodes = "";
  const ac = body.audio_code_string ?? body.audioCodeString;
  if (Array.isArray(ac)) audioCodes = ac.map(String).join(",");
  else if (ac != null && ac !== "") audioCodes = str(ac);
  const runLm = wantsAceLm(body, audioCodes);
  const audioFormat = str(body.audio_format ?? body.audioFormat ?? "mp3").toLowerCase();
  const outputFormat = audioFormat === "wav" ? "wav16" : audioFormat;
  const useFormat = parseFormBoolean(body.use_format ?? body.useFormat ?? body.format, false);
  const lmMode = useFormat ? "format" : sampleMode ? "inspire" : "generate";

  const req: Record<string, unknown> = {
    caption: prompt,
    lyrics,
    bpm: num(body.bpm, 0),
    duration: num(body.audio_duration ?? body.duration ?? body.audioDuration ?? body.target_duration, 0),
    keyscale: str(body.key_scale ?? body.keyscale ?? body.keyScale ?? ""),
    timesignature: str(body.time_signature ?? body.timesignature ?? body.timeSignature ?? ""),
    vocal_language: str(body.vocal_language ?? body.vocalLanguage ?? "en"),
    seed: useRandomSeed ? -1 : seed,
    lm_batch_size: runLm ? batchSize : 1,
    synth_batch_size: runLm ? 1 : batchSize,
    lm_temperature: num(body.lm_temperature ?? body.lmTemperature, 0.85),
    lm_cfg_scale: num(body.lm_cfg_scale ?? body.lmCfgScale, 2.0),
    lm_top_p: num(body.lm_top_p ?? body.lmTopP, 0.9),
    lm_top_k: num(body.lm_top_k ?? body.lmTopK, 0) || 0,
    lm_negative_prompt: str(body.lm_negative_prompt ?? body.lmNegativePrompt ?? ""),
    use_cot_caption: parseFormBoolean(body.use_cot_caption ?? body.useCotCaption, true),
    audio_codes: audioCodes,
    inference_steps: num(body.inference_steps ?? body.inferenceSteps, defaultInference),
    guidance_scale: num(body.guidance_scale ?? body.guidanceScale, defaultGuidance),
    shift: num(body.shift, defaultShift),
    dcw_scaler: num(body.dcw_scaler ?? body.dcwScaler, 0),
    dcw_high_scaler: num(body.dcw_high_scaler ?? body.dcwHighScaler, 0),
    dcw_mode: str(body.dcw_mode ?? body.dcwMode ?? "low"),
    audio_cover_strength: num(body.audio_cover_strength ?? body.audioCoverStrength, 1.0),
    cover_noise_strength: num(body.cover_noise_strength ?? body.coverNoiseStrength, 0),
    repainting_start: num(body.repainting_start ?? body.repaintingStart, 0),
    repainting_end:
      body.repainting_end != null
        ? num(body.repainting_end, -1)
        : body.repaintingEnd != null
          ? num(body.repaintingEnd, -1)
          : -1,
    latent_shift: num(body.latent_shift ?? body.latentShift, 0),
    latent_rescale: num(body.latent_rescale ?? body.latentRescale, 1),
    task_type: taskType,
    track: str(body.track ?? body.lego ?? body.track_name ?? body.trackName ?? ""),
    solver: str(body.solver ?? body.infer_method ?? body.inferMethod ?? "euler"),
    stork_substeps: num(body.stork_substeps ?? body.storkSubsteps, 10),
    lm_mode: lmMode,
    output_format: outputFormat,
    peak_clip: num(body.peak_clip ?? body.peakClip, 10),
    mp3_bitrate: num(body.mp3_bitrate ?? body.mp3Bitrate, config.mp3Bitrate),
    synth_model: selection.synthModel ?? "",
    lm_model: selection.lmModel ?? "",
    adapter: selection.adapter ?? "",
    adapter_scale: selection.adapterScale ?? 1,
    vae: selection.vae ?? "",
  };

  const desc = body.sample_query ?? body.sampleQuery ?? body.description ?? body.desc;
  if (desc) req.caption = str(desc);

  if (sampleMode && !req.caption) {
    req.caption = "Original instrumental music with varied instrumentation and emotional progression";
  }

  const timesteps = body.timesteps;
  const customTimesteps = body.custom_timesteps ?? body.customTimesteps ?? timesteps;
  if (typeof customTimesteps === "string" && customTimesteps.trim()) {
    req.custom_timesteps = customTimesteps.trim();
  }

  return validateAceRequest(req);
}

/** Whether to run ace-lm before synthesis under the official task-mode rules. */
export function shouldRunAceLm(body: Record<string, unknown>, reqJson: Record<string, unknown>): boolean {
  if (body[INTERNAL_LM_ENABLED_FIELD] === false) return false;
  return wantsAceLm(body, String(reqJson.audio_codes ?? ""));
}

/** Resolve a legacy LM path field to the exact registry filename expected by upstream. */
export function resolveLmModelName(body: Record<string, unknown>): string {
  const resolved = resolveLmPath(body);
  return resolved ? basename(resolved) : "";
}

export function resolveLmPath(body: Record<string, unknown>): string {
  const p = body.lm_model_path ?? body.lmModelPath;
  if (typeof p === "string" && p.trim()) {
    const resolved = resolveModelFile(p.trim());
    const dir = config.modelsDir;
    if (dir && !isPathWithin(resolved, dir)) {
      throw new Error(
        `lm_model_path is not within the configured models directory`
      );
    }
    return resolved;
  }
  return config.lmModelPath;
}

/** Resolve a frontend model label to the exact DiT registry filename expected by upstream. */
export function resolveSynthModelName(body: Record<string, unknown>): string {
  const taskType = String(body.task_type ?? body.taskType ?? "").toLowerCase();
  /** Lego requires a base/SFT DiT; preserve the proxy's base-model selection. */
  if (taskType === "lego" || taskType === "extract" || taskType === "complete") {
    const basePath = config.legoDitPath;
    if (basePath) return basename(basePath);
    throw new Error(
      `${taskType} requires an acestep-v15-base or SFT DiT in ACESTEP_MODELS_DIR`
    );
  }

  const modelName = typeof body.model === "string" ? body.model.trim() : "";
  if (modelName) {
    if (config.modelMap[modelName]) return basename(config.modelMap[modelName]!);
    const scanned = config.scannedModelMap;
    if (scanned[modelName]) return basename(scanned[modelName]!);
    const known = [...Object.keys(config.modelMap), ...Object.keys(scanned)].sort().join(", ") || "(none)";
    throw new Error(
      `Unknown model "${modelName}". Known: ${known}. Use GET /v1/models to list available models.`
    );
  }

  if (!config.modelsDir) return "";
  const configured = config.modelMap[config.defaultModel] ?? config.scannedModelMap[config.defaultModel];
  return configured ? basename(configured) : config.defaultModel;
}

export function resolvedModelName(body: Record<string, unknown>): string {
  const modelName = typeof body.model === "string" ? body.model.trim() : "";
  return modelName || resolveSynthModelName(body) || config.defaultModel;
}

async function exec(
  cwd: string,
  cmd: string,
  args: string[],
  meta: { taskId: string; phase: "ace-lm" | "ace-synth" }
): Promise<void> {
  throwIfCancelled(meta.taskId);
  const quiet = process.env.ACESTEP_QUIET_SUBPROCESS === "1";
  const tag = `[acestep-api] ${meta.taskId} ${meta.phase}`;
  if (!quiet) {
    const quoted = args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a));
    console.log(`${tag} $ ${cmd} ${quoted.join(" ")}`);
  }
  const proc = Bun.spawn([cmd, ...args], {
    cwd,
    stdout: quiet ? "pipe" : "inherit",
    stderr: quiet ? "pipe" : "inherit",
  });
  activeProcesses.set(meta.taskId, proc);
  try {
    let captured = "";
    if (quiet) {
      const [out, err] = await Promise.all([
        new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
        new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
      ]);
      captured = (err || out).trim();
    }
    const code = await proc.exited;
    throwIfCancelled(meta.taskId);
    if (!quiet && code !== 0) {
      console.error(`${tag} exited with code ${code}`);
    }
    if (code !== 0) {
      throw new Error(
        captured
          ? `exit ${code}: ${captured}`
          : `exit ${code} (unset ACESTEP_QUIET_SUBPROCESS or set to 0 to stream ace-lm/ace-synth logs)`
      );
    }
  } finally {
    if (activeProcesses.get(meta.taskId) === proc) activeProcesses.delete(meta.taskId);
  }
}

/** Sorted paths: request0.json, request1.json, ... (excludes request.json). */
async function listNumberedRequestJsons(jobDir: string): Promise<string[]> {
  const entries = await readdir(jobDir);
  const re = /^request(\d+)\.json$/;
  return entries
    .filter((e) => re.test(e))
    .sort((a, b) => Number(re.exec(a)![1]) - Number(re.exec(b)![1]))
    .map((e) => join(jobDir, e));
}

/** Output files from ace-synth batch: request00.mp3, request10.mp3, ... */
async function listSynthOutputs(jobDir: string, ext: string): Promise<string[]> {
  const entries = await readdir(jobDir);
  const re = new RegExp(`^request\\d+\\.${ext}$`);
  return entries
    .filter((e) => re.test(e))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((e) => join(jobDir, e));
}

async function readResultMetas(requestJsonPath: string): Promise<{
  caption: string;
  lyrics: string;
  bpm?: number;
  duration?: number;
  keyscale: string;
  timesignature: string;
  seed_value: string;
}> {
  try {
    const raw = await readFile(requestJsonPath, "utf8");
    const j = JSON.parse(raw) as Record<string, unknown>;
    return {
      caption: String(j.caption ?? ""),
      lyrics: String(j.lyrics ?? ""),
      bpm: typeof j.bpm === "number" ? j.bpm : j.bpm != null ? Number(j.bpm) : undefined,
      duration: typeof j.duration === "number" ? j.duration : j.duration != null ? Number(j.duration) : undefined,
      keyscale: String(j.keyscale ?? ""),
      timesignature: String(j.timesignature ?? ""),
      seed_value: String(j.seed ?? "-1"),
    };
  } catch {
    return { caption: "", lyrics: "", keyscale: "", timesignature: "", seed_value: "-1" };
  }
}

export type LmHelperKind = "create_sample" | "format_caption" | "format_lyrics";

function update(value: unknown, extra: Record<string, unknown> = {}) {
  return { value, __type__: "update", ...extra };
}

/**
 * Run an ACE-Step authoring helper through `ace-lm` without invoking
 * `ace-synth`. The result is stored as the ordered Gradio output array.
 */
export async function runLmHelper(taskId: string): Promise<void> {
  const t = store.getTask(taskId);
  if (!t || t.status !== 0) return;

  const body = mergeMetadata(t._body ?? {});
  const kind = String(body._gradio_helper_kind ?? "") as LmHelperKind;
  const jobDir = join(config.tmpDir, taskId);
  const requestPath = join(jobDir, "request.json");
  const started = Date.now();

  try {
    if (!["create_sample", "format_caption", "format_lyrics"].includes(kind)) {
      throw new Error(`Unknown LM helper: ${kind || "(missing)"}`);
    }
    throwIfCancelled(taskId);
    await mkdir(jobDir, { recursive: true });

    const reqJson = apiToRequestJson(body, {
      lmModel: resolveLmModelName(body),
    });
    await writeFile(requestPath, JSON.stringify(reqJson));

    const modelsDir = config.modelsDir ? toAbsolutePath(config.modelsDir) : "";
    if (!modelsDir) {
      throw new Error("ACESTEP_MODELS_DIR is required by the official acestep.cpp runtime");
    }
    const aceLm = join(
      config.acestepBinDir,
      process.platform === "win32" ? "ace-lm.exe" : "ace-lm",
    );
    await exec(jobDir, aceLm, ["--models", modelsDir, "--request", toAbsolutePath(requestPath)], {
      taskId,
      phase: "ace-lm",
    });
    throwIfCancelled(taskId);

    const numbered = await listNumberedRequestJsons(jobDir);
    const resultPath = numbered[0] ?? requestPath;
    const parsed = JSON.parse(await readFile(resultPath, "utf8")) as Record<string, unknown>;
    const caption = String(parsed.caption ?? reqJson.caption ?? "");
    const sourceLyrics = String(parsed.lyrics ?? reqJson.lyrics ?? "");
    const instrumental = parseFormBoolean(body.instrumental, false);
    const lyrics = instrumental && kind === "create_sample" ? "" : sourceLyrics;
    const bpm = Number(parsed.bpm ?? reqJson.bpm ?? 0);
    const duration = Number(parsed.duration ?? reqJson.duration ?? -1);
    const keyScale = String(parsed.keyscale ?? parsed.key_scale ?? reqJson.keyscale ?? "");
    const language = String(
      parsed.vocal_language ?? parsed.language ?? reqJson.vocal_language ?? body.vocal_language ?? "en",
    );
    const timeSignature = String(
      parsed.timesignature ?? parsed.time_signature ?? reqJson.timesignature ?? "",
    );

    let data: unknown[];
    if (kind === "create_sample") {
      data = [
        caption,
        lyrics,
        Number.isFinite(bpm) ? bpm : 0,
        Number.isFinite(duration) ? duration : -1,
        keyScale,
        language,
        language,
        timeSignature,
        instrumental,
        update(null, { interactive: true }),
        true,
        true,
        false,
        "Sample created",
        update("Custom"),
      ];
    } else if (kind === "format_caption") {
      data = [
        caption,
        Number.isFinite(bpm) ? bpm : 0,
        Number.isFinite(duration) ? duration : -1,
        keyScale,
        language,
        timeSignature,
        true,
        "Caption formatted",
      ];
    } else {
      data = [
        lyrics,
        Number.isFinite(bpm) ? bpm : 0,
        Number.isFinite(duration) ? duration : -1,
        keyScale,
        language,
        timeSignature,
        false,
        "Lyrics formatted",
      ];
    }

    store.setTaskResult(taskId, JSON.stringify(data));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    store.setTaskFailed(taskId, message);
  } finally {
    cancelledTasks.delete(taskId);
    store.recordJobDuration(Date.now() - started);
    await removePathIfUnder(jobDir, config.tmpDir);
  }
}

export async function runPipeline(taskId: string): Promise<void> {
  const t = store.getTask(taskId);
  if (!t || t.status !== 0) return;

  const rawBody = t._body ?? {};
  const body = mergeMetadata(rawBody);
  const jobDir = join(config.tmpDir, taskId);
  const requestPath = join(jobDir, "request.json");
  const started = Date.now();

  try {
    throwIfCancelled(taskId);
    await mkdir(jobDir, { recursive: true });
    /** Uploaded or path-based source and independent timbre reference audio. */
    const explicitSourceAudio = String(body.src_audio_path ?? "").trim();
    const rawReferenceAudio = String(body.reference_audio_path ?? "").trim();
    const taskType = String(body.task_type ?? body.taskType ?? "text2music").toLowerCase();
    const needsSource = ["cover", "cover-nofsq", "repaint", "lego", "extract", "complete"].includes(taskType);
    // Retain legacy REST behavior where a source-mode request supplied only
    // reference_audio, while keeping text2music reference audio independent.
    const referenceUsedAsSource =
      !explicitSourceAudio && needsSource && Boolean(rawReferenceAudio);
    const rawSourceAudio =
      explicitSourceAudio || (referenceUsedAsSource ? rawReferenceAudio : "");
    const refAudioForSynth = referenceUsedAsSource ? "" : rawReferenceAudio;
    const lora = config.loraPath;
    const reqJson = apiToRequestJson(body, {
      synthModel: resolveSynthModelName(body),
      lmModel: resolveLmModelName(body),
      adapter: lora ? basename(lora) : "",
      adapterScale: config.loraScale,
    });

    await writeFile(requestPath, JSON.stringify(reqJson, null, 0));

    /** Official CLI binaries discover and select models through a shared registry directory. */
    const binDir = config.acestepBinDir;
    const aceLm = join(binDir, process.platform === "win32" ? "ace-lm.exe" : "ace-lm");
    const aceSynth = join(binDir, process.platform === "win32" ? "ace-synth.exe" : "ace-synth");

    const modelsDir = config.modelsDir ? toAbsolutePath(config.modelsDir) : "";
    if (!modelsDir) {
      throw new Error("ACESTEP_MODELS_DIR is required by the official acestep.cpp runtime");
    }

    const lmModelName = String(reqJson.lm_model ?? "");
    const needLm = shouldRunAceLm(body, reqJson);

    console.log(
      `[acestep-api] ${taskId} request: thinking=${parseFormBoolean(body.thinking, false)} use_format=${parseFormBoolean(body.use_format ?? body.useFormat ?? body.format, false)} sample_mode=${parseFormBoolean(body.sample_mode ?? body.sampleMode, false)} needLm=${needLm} lmModel=${lmModelName || "(registry default)"}`
    );

    if (needLm) {
      await exec(jobDir, aceLm, ["--models", modelsDir, "--request", toAbsolutePath(requestPath)], {
        taskId,
        phase: "ace-lm",
      });
      throwIfCancelled(taskId);
    }

    const numbered = await listNumberedRequestJsons(jobDir);
    if (!numbered.length) {
      const request0Path = join(jobDir, "request0.json");
      await writeFile(request0Path, JSON.stringify(reqJson, null, 0));
      numbered.push(request0Path);
    }

    const modelLabel = resolvedModelName(body);

    const outputFormat = String(reqJson.output_format ?? "mp3").toLowerCase();
    const wantWav = outputFormat.startsWith("wav");

    const synthArgs: string[] = ["--models", modelsDir];
    if (rawSourceAudio) {
      const resolvedSrc = resolveReferenceAudioPath(rawSourceAudio);
      if (
        !isPathWithin(resolvedSrc, resolve(config.tmpDir)) &&
        !isPathWithin(resolvedSrc, resolve(config.audioStorageDir))
      ) {
        throw new Error("Source audio path must be within the configured storage directories");
      }
      synthArgs.push("--src-audio", toAbsolutePath(resolvedSrc));
    }
    if (refAudioForSynth) {
      const resolvedRef = resolveReferenceAudioPath(refAudioForSynth);
      if (
        !isPathWithin(resolvedRef, resolve(config.tmpDir)) &&
        !isPathWithin(resolvedRef, resolve(config.audioStorageDir))
      ) {
        throw new Error("Reference audio path must be within the configured storage directories");
      }
      synthArgs.push("--ref-audio", toAbsolutePath(resolvedRef));
    }
    synthArgs.push("--request", ...numbered.map(toAbsolutePath));

    if (lora) {
      synthArgs.push("--adapters", dirname(toAbsolutePath(lora)));
    }
    const vc = config.vaeChunk;
    const vo = config.vaeOverlap;
    if (vc) synthArgs.push("--vae-chunk", vc);
    if (vo) synthArgs.push("--vae-overlap", vo);

    await exec(jobDir, aceSynth, synthArgs, { taskId, phase: "ace-synth" });
    throwIfCancelled(taskId);

    const ext = wantWav ? "wav" : "mp3";
    let outs = await listSynthOutputs(jobDir, ext);
    if (!outs.length && ext === "mp3") {
      outs = await listSynthOutputs(jobDir, "wav");
    }
    if (!outs.length) throw new Error("ace-synth did not produce output");

    await mkdir(config.audioStorageDir, { recursive: true });

    const metas0 = await readResultMetas(numbered[0]!);
    const lmLabel = needLm ? lmModelName || "registry-default" : "";

    const items: Array<{
      file: string;
      wave: string;
      status: number;
      create_time: number;
      env: string;
      prompt: string;
      lyrics: string;
      metas: { bpm?: number; duration?: number; genres?: string; keyscale?: string; timesignature?: string };
      generation_info: string;
      seed_value: string;
      lm_model: string;
      dit_model: string;
    }> = [];

    for (let i = 0; i < outs.length; i++) {
      const outFile = outs[i]!;
      const outExt = outFile.endsWith(".wav") ? "wav" : "mp3";
      const storedName = outs.length === 1 ? `${taskId}.${outExt}` : `${taskId}_${i}.${outExt}`;
      const storedPath = join(config.audioStorageDir, storedName);
      await rename(outFile, storedPath);

      const audioUrl = `/v1/audio?path=${encodeURIComponent("/" + storedName)}`;
      const metaSource = i === 0 ? metas0 : await readResultMetas(numbered[Math.min(i, numbered.length - 1)]!);

      items.push({
        file: audioUrl,
        wave: "",
        status: 1,
        create_time: Math.floor(t.created_at / 1000),
        env: "development",
        prompt: metaSource.caption || String(reqJson.caption ?? ""),
        lyrics: metaSource.lyrics || String(reqJson.lyrics ?? ""),
        metas: {
          bpm: metaSource.bpm,
          duration: metaSource.duration,
          genres: "",
          keyscale: metaSource.keyscale || String(reqJson.keyscale ?? ""),
          timesignature: metaSource.timesignature || String(reqJson.timesignature ?? ""),
        },
        generation_info: "acestep.cpp",
        seed_value: metaSource.seed_value,
        lm_model: lmLabel,
        dit_model: modelLabel,
      });
    }

    store.setTaskResult(taskId, JSON.stringify(items));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const reqSnapshot = apiToRequestJson(body);
    const failItem = {
      file: "",
      wave: "",
      status: 2,
      create_time: Math.floor(t.created_at / 1000),
      env: "development",
      prompt: String(reqSnapshot.caption ?? ""),
      lyrics: String(reqSnapshot.lyrics ?? ""),
      metas: {
        bpm: undefined as number | undefined,
        duration: undefined as number | undefined,
        genres: "",
        keyscale: "",
        timesignature: "",
      },
      generation_info: msg,
      seed_value: "",
      lm_model: "",
      dit_model: resolvedModelName(body),
    };
    store.setTaskFailed(taskId, msg, JSON.stringify([failItem]));
  } finally {
    cancelledTasks.delete(taskId);
    store.recordJobDuration(Date.now() - started);
    await removePathIfUnder(jobDir, config.tmpDir);
  }
}

export function generateTaskId(): string {
  return randomUUID();
}
