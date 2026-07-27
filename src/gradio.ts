import { randomUUID } from "crypto";
import { basename, isAbsolute, join, resolve } from "path";
import { mkdir } from "fs/promises";
import { config } from "./config";
import { requireAuth } from "./auth";
import * as queue from "./queue";
import * as store from "./store";
import { generateTaskId, requestNeedsAceLm, runLmHelper } from "./worker";
import { getGradioEndpoint, gradioApiInfo, gradioConfig, type GradioEndpoint } from "./gradioContract";
import { isPathWithin, removePathIfUnder, sweepOldChildDirs } from "./paths";
import { INTERNAL_LM_ENABLED_FIELD, snapshotModelSelection } from "./modelState";

interface GradioSubmission {
  fn_index: number;
  data: unknown[];
  session_hash: string;
}

export interface GradioEvent {
  id: string;
  sessionHash: string;
  fnIndex: number;
  origin: string;
  taskId?: string;
  signal: AbortSignal;
  abortController: AbortController;
  messages: Array<Record<string, unknown>>;
  createdAt: number;
  completedAt?: number;
  done: boolean;
}

export type NamedFunctionExecutor = (
  endpoint: GradioEndpoint,
  data: unknown[],
  event: GradioEvent,
) => Promise<unknown[]>;

const events = new Map<string, GradioEvent>();
const activeSseClosers = new Set<() => void>();
const encoder = new TextEncoder();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, x-gradio-user",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: corsHeaders });
}

function safeNumber(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function valuesByName(endpoint: GradioEndpoint, data: unknown[]): Record<string, unknown> {
  return Object.fromEntries(endpoint.parameters.map((parameter, index) => [parameter.name, data[index]]));
}

function stripBitrate(value: unknown): number {
  const parsed = parseInt(String(value ?? "128").replace(/k$/i, ""), 10);
  return Number.isFinite(parsed) ? parsed : 128;
}

function resolveInputFile(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const file = value as { path?: unknown };
  if (typeof file.path !== "string" || !file.path.trim()) return "";
  const raw = file.path.trim();

  if (isAbsolute(raw)) {
    const absolute = resolve(raw);
    if (
      isPathWithin(absolute, config.tmpDir) ||
      isPathWithin(absolute, config.audioStorageDir)
    ) {
      return absolute;
    }
    throw new Error("Gradio file path is outside the API storage directories");
  }

  const token = raw.replace(/^[/\\]+/, "");
  if (!token.startsWith("gradio-upload/")) {
    throw new Error("Unknown Gradio upload token");
  }
  const absolute = resolve(join(config.tmpDir, token));
  if (!isPathWithin(absolute, config.tmpDir)) throw new Error("Invalid Gradio upload path");
  return absolute;
}

async function waitForTask(taskId: string): Promise<store.Task> {
  while (true) {
    const task = store.getTask(taskId);
    if (!task) throw new Error("ACE-Step task disappeared");
    if (task.status === 1) return task;
    if (task.status === 2) throw new Error(task.error || "ACE-Step task failed");
    await Bun.sleep(50);
  }
}

function outputFile(origin: string, item: store.TaskResultItem) {
  const parsed = new URL(item.file, origin);
  const name = basename(decodeURIComponent(parsed.searchParams.get("path") ?? parsed.pathname));
  const token = `audio/${name}`;
  return {
    path: token,
    url: `${origin}/gradio_api/file=${encodeURIComponent(token)}`,
    orig_name: name,
    meta: { _type: "gradio.FileData" },
  };
}

export function mapGradioGenerationOutputs(
  origin: string,
  task: store.Task,
): unknown[] {
  const items = JSON.parse(task.result ?? "[]") as store.TaskResultItem[];
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("ACE-Step generation returned no result items");
  }
  const files = items.map((item) => outputFile(origin, item));
  const first = items[0]!;
  const details = [
    first.generation_info,
    first.metas.bpm != null ? `BPM: ${first.metas.bpm}` : "",
    first.metas.duration != null ? `Duration: ${first.metas.duration}` : "",
    first.metas.keyscale ? `Key: ${first.metas.keyscale}` : "",
    first.metas.timesignature ? `Time Signature: ${first.metas.timesignature}` : "",
  ].filter(Boolean).join("\n");

  const out = new Array(55).fill(null);
  for (let i = 0; i < Math.min(files.length, 8); i++) out[i] = files[i];
  out[8] = files;
  out[9] = details;
  out[10] = "Generation completed";
  out[11] = items
    .map((item) => item.seed_value)
    .filter((seed) => seed !== undefined && seed !== null && String(seed) !== "")
    .join(",") || "-1";
  for (let i = 36; i <= 43; i++) out[i] = "";
  out[44] = null;
  out[45] = false;
  out[46] = 0;
  out[47] = 1;
  out[48] = [];
  out[49] = {};
  out[53] = "";
  return out;
}

export function mapGradioGenerationBody(
  endpoint: GradioEndpoint,
  data: unknown[],
): Record<string, unknown> {
  const input = valuesByName(endpoint, data);
  const referencePath = resolveInputFile(input.reference_audio);
  const sourcePath = resolveInputFile(input.src_audio);
  const inferMethod = String(input.infer_method ?? "ode").toLowerCase();
  const samplerMode = String(input.sampler_mode ?? "euler").toLowerCase();

  if (input.auto_score === true) {
    throw new Error("ACE-Step score generation is not supported by acestep.cpp");
  }
  if (String(input.scheduler_type ?? "linear").toLowerCase() !== "linear") {
    throw new Error("Non-linear scheduler_type values are not supported by acestep.cpp");
  }
  if (safeNumber(input.velocity_norm_threshold, 0) !== 0) {
    throw new Error("velocity_norm_threshold is not supported by acestep.cpp");
  }
  if (safeNumber(input.velocity_ema_factor, 0) !== 0) {
    throw new Error("velocity_ema_factor is not supported by acestep.cpp");
  }
  if (input.use_adg === true) {
    throw new Error("Adaptive Dual Guidance is not supported by acestep.cpp");
  }
  if (
    safeNumber(input.cfg_interval_start, 0) !== 0 ||
    safeNumber(input.cfg_interval_end, 1) !== 1
  ) {
    throw new Error("Custom CFG intervals are not supported by acestep.cpp");
  }
  if (safeNumber(input.mp3_sample_rate, 48_000) !== 48_000) {
    throw new Error("acestep.cpp output is fixed at 48000 Hz");
  }
  if (Array.isArray(input.complete_track_classes) && input.complete_track_classes.length > 0) {
    throw new Error("complete_track_classes is not supported by acestep.cpp");
  }
  if (input.enable_normalization === false) {
    throw new Error("Disabling output normalization is not supported by acestep.cpp");
  }
  if (safeNumber(input.normalization_db, -1) !== -1) {
    throw new Error("Custom normalization_db is not supported by acestep.cpp");
  }
  if (
    safeNumber(input.fade_in_duration, 0) !== 0 ||
    safeNumber(input.fade_out_duration, 0) !== 0
  ) {
    throw new Error("Output fades are not supported by acestep.cpp");
  }
  if (String(input.repaint_mode ?? "balanced").toLowerCase() !== "balanced") {
    throw new Error("Only the balanced repaint_mode is supported by acestep.cpp");
  }
  if (safeNumber(input.repaint_strength, 0.5) !== 0.5) {
    throw new Error("Custom repaint_strength is not supported by acestep.cpp");
  }
  if (input.autogen_checkbox === true) {
    throw new Error("Automatic background batch generation is not supported");
  }
  if (input.constrained_decoding_debug === true) {
    throw new Error("Python constrained-decoding debug output is not supported");
  }
  if (input.allow_lm_batch === false) {
    throw new Error("Disabling LM batching is not supported by acestep.cpp");
  }
  if (safeNumber(input.lm_batch_chunk_size, 8) !== 8) {
    throw new Error("Custom LM batch chunk sizes are not supported by acestep.cpp");
  }

  const instruction = String(input.instruction_display_gen ?? "").trim();
  const standardInstructions = [
    "Generate audio semantic tokens based on the given conditions:",
    "Repaint the mask area based on the given conditions:",
    "Fill the audio semantic mask based on the given conditions:",
  ];
  if (instruction && !standardInstructions.includes(instruction)) {
    throw new Error("Custom Python generation instructions are not supported");
  }

  return {
    prompt: input.captions,
    lyrics: input.lyrics,
    bpm: input.bpm,
    key_scale: input.key_scale,
    time_signature: input.time_signature,
    vocal_language: input.vocal_language,
    inference_steps: input.inference_steps,
    guidance_scale: input.guidance_scale,
    use_random_seed: input.random_seed_checkbox,
    seed: input.seed,
    reference_audio_path: referencePath || undefined,
    src_audio_path: sourcePath || undefined,
    audio_duration: Math.max(0, safeNumber(input.audio_duration, 0)),
    batch_size: input.batch_size_input,
    audio_code_string: input.text2music_audio_code_string,
    repainting_start: input.repainting_start,
    repainting_end: input.repainting_end,
    audio_cover_strength: input.audio_cover_strength,
    cover_noise_strength: input.cover_noise_strength,
    task_type: input.task_type,
    shift: input.shift,
    solver: inferMethod === "sde" ? "sde" : samplerMode || "euler",
    custom_timesteps: input.custom_timesteps,
    audio_format: input.audio_format,
    mp3_bitrate: stripBitrate(input.mp3_bitrate),
    lm_temperature: input.lm_temperature,
    thinking: input.think_checkbox,
    lm_cfg_scale: input.lm_cfg_scale,
    lm_top_k: input.lm_top_k,
    lm_top_p: input.lm_top_p,
    lm_negative_prompt: input.lm_negative_prompt,
    use_cot_caption: input.use_cot_caption === true || input.use_cot_metas === true,
    use_cot_language: input.use_cot_language,
    track_name: input.track_name,
    latent_shift: input.latent_shift,
    latent_rescale: input.latent_rescale,
  };
}

function helperBody(endpoint: GradioEndpoint, data: unknown[]): Record<string, unknown> {
  const input = valuesByName(endpoint, data);
  if (endpoint.name === "create_sample") {
    const query = String(input.query ?? "").trim();
    if (!query) throw new Error("query is required");
    return {
      _gradio_helper_kind: endpoint.name,
      prompt: query,
      sample_query: query,
      sample_mode: true,
      instrumental: input.instrumental,
      lyrics: "",
      vocal_language: input.vocal_lang,
      lm_temperature: input.temp,
      lm_top_k: input.top_k,
      lm_top_p: input.top_p,
      batch_size: 1,
      task_type: "text2music",
    };
  }
  return {
    _gradio_helper_kind: endpoint.name,
    prompt: input.caption,
    lyrics: input.lyrics,
    bpm: input.bpm,
    audio_duration: Math.max(0, safeNumber(input.duration, 0)),
    key_scale: input.key_scale,
    time_signature: input.time_sig,
    lm_temperature: input.temp,
    lm_top_k: input.top_k,
    lm_top_p: input.top_p,
    use_format: true,
    thinking: true,
    batch_size: 1,
    task_type: "text2music",
  };
}

async function executeWithApiQueue(
  endpoint: GradioEndpoint,
  data: unknown[],
  event: GradioEvent,
): Promise<unknown[]> {
  if (event.signal.aborted) throw new Error("Cancelled");
  if (endpoint.name === "load_random_simple_description") {
    const examples = [
      ["an upbeat pop song with bright guitars and an anthemic chorus", false, "en"],
      ["a cinematic instrumental with strings, brass, and a slow emotional build", true, "unknown"],
    ];
    return examples[Math.floor(Math.random() * examples.length)]!;
  }

  const taskId = generateTaskId();
  event.taskId = taskId;
  const isGeneration = endpoint.name === "generation_wrapper";
  const body = snapshotModelSelection(
    isGeneration ? mapGradioGenerationBody(endpoint, data) : helperBody(endpoint, data),
  );
  if (
    body[INTERNAL_LM_ENABLED_FIELD] === false &&
    (!isGeneration || requestNeedsAceLm(body))
  ) {
    throw new Error("This Gradio operation requires ace-lm, but the active LM is disabled");
  }
  const queued = queue.enqueue(taskId, body, isGeneration ? undefined : runLmHelper);
  if (!queued.ok) throw new Error(queued.error || "ACE-Step queue rejected the task");

  try {
    const task = await waitForTask(taskId);
    if (event.signal.aborted) throw new Error("Cancelled");
    if (isGeneration) return mapGradioGenerationOutputs(event.origin, task);
    const result = JSON.parse(task.result ?? "[]");
    if (!Array.isArray(result)) throw new Error("LM helper returned an invalid result");
    return result;
  } finally {
    const paths = [body.reference_audio_path, body.src_audio_path]
      .filter((value): value is string => typeof value === "string" && value.includes("gradio-upload"));
    for (const path of paths) {
      await removePathIfUnder(path, config.tmpDir);
    }
  }
}

function push(event: GradioEvent, message: Record<string, unknown>): void {
  event.messages.push({ ...message, event_id: event.id });
}

async function runEvent(
  event: GradioEvent,
  endpoint: GradioEndpoint,
  data: unknown[],
  executor: NamedFunctionExecutor,
) {
  const started = Date.now();
  push(event, {
    msg: "estimation",
    rank: 0,
    queue_size: queue.queueSize().queued,
    rank_eta: 0,
    success: true,
  });
  push(event, { msg: "process_starts", rank: 0, eta: 0, success: true });
  try {
    const output = await executor(endpoint, data, event);
    push(event, {
      msg: "process_completed",
      output: {
        data: output,
        is_generating: false,
        duration: (Date.now() - started) / 1000,
        average_duration: (Date.now() - started) / 1000,
        changed_state_ids: [],
      },
      success: true,
    });
  } catch (error) {
    push(event, {
      msg: "process_completed",
      output: {
        error: error instanceof Error ? error.message : String(error),
        visible: true,
        duration: (Date.now() - started) / 1000,
      },
      success: false,
    });
  } finally {
    event.done = true;
    event.completedAt = Date.now();
  }
}

function sseResponse(sessionHash: string): Response {
  let timer: ReturnType<typeof setInterval> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let closeStream = () => {};
  const sent = new Map<string, number>();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        if (heartbeat) clearInterval(heartbeat);
        activeSseClosers.delete(closeStream);
        try {
          controller.close();
        } catch {
          // The client may already have closed the stream.
        }
      };
      closeStream = close;
      activeSseClosers.add(close);
      try {
        controller.enqueue(encoder.encode(": connected\n\n"));
      } catch {
        close();
        return;
      }
      const flush = () => {
        if (closed) return;
        try {
          for (const event of events.values()) {
            if (event.sessionHash !== sessionHash) continue;
            const cursor = sent.get(event.id) ?? 0;
            for (let i = cursor; i < event.messages.length; i++) {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(event.messages[i])}\n\n`),
              );
            }
            sent.set(event.id, event.messages.length);
          }
        } catch {
          close();
        }
      };
      flush();
      timer = setInterval(flush, 25);
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ msg: "heartbeat" })}\n\n`));
        } catch {
          close();
        }
      }, 15_000);
      timer.unref?.();
      heartbeat.unref?.();
    },
    cancel() {
      closeStream();
    },
  });

  return new Response(stream, {
    headers: {
      ...corsHeaders,
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

/** Close all shared SSE connections during tests or graceful process shutdown. */
export function closeGradioStreams(): void {
  for (const close of [...activeSseClosers]) close();
}

async function upload(req: Request): Promise<Response> {
  const declaredBytes = Number(req.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(declaredBytes) && declaredBytes > config.gradioMaxUploadBytes) {
    return json({ error: `upload exceeds ${config.gradioMaxUploadBytes} bytes` }, 413);
  }
  const form = await req.formData();
  const files = form.getAll("files").filter((value): value is File => value instanceof File);
  if (!files.length) return json({ error: "files required" }, 400);
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > config.gradioMaxUploadBytes) {
    return json({ error: `upload exceeds ${config.gradioMaxUploadBytes} bytes` }, 413);
  }
  const uploadId = randomUUID();
  const uploadDir = join(config.tmpDir, "gradio-upload", uploadId);
  await mkdir(uploadDir, { recursive: true });
  const stored: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const rawName = file.name && file.name !== "blob" ? basename(file.name) : `upload-${i}.bin`;
    const safeName = !rawName || rawName === "." || rawName === ".." ? `upload-${i}.bin` : rawName;
    const target = resolve(join(uploadDir, safeName));
    if (!isPathWithin(target, uploadDir)) return json({ error: "invalid file name" }, 400);
    await Bun.write(target, file);
    stored.push(`gradio-upload/${uploadId}/${safeName}`.replace(/\\/g, "/"));
  }
  return json(stored);
}

async function serveGradioFile(path: string): Promise<Response> {
  const token = decodeURIComponent(path).replace(/^[/\\]+/, "");
  let filePath: string;
  if (token.startsWith("audio/")) {
    filePath = resolve(join(config.audioStorageDir, token.slice("audio/".length)));
    if (!isPathWithin(filePath, config.audioStorageDir)) return new Response("Not Found", { status: 404 });
  } else if (token.startsWith("gradio-upload/")) {
    filePath = resolve(join(config.tmpDir, token));
    if (!isPathWithin(filePath, config.tmpDir)) return new Response("Not Found", { status: 404 });
  } else {
    return new Response("Not Found", { status: 404 });
  }
  const file = Bun.file(filePath);
  if (!(await file.exists())) return new Response("Not Found", { status: 404 });
  return new Response(file, { headers: corsHeaders });
}

export function createGradioHandler(
  executor: NamedFunctionExecutor = executeWithApiQueue,
): (req: Request) => Promise<Response | null> {
  return async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "OPTIONS" && (path === "/config" || path.startsWith("/gradio_api"))) {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (path === "/config" && req.method === "GET") {
      return json(gradioConfig(url.origin));
    }
    if (path === "/gradio_api/info" && req.method === "GET") {
      return json(gradioApiInfo());
    }
    if (path === "/gradio_api/upload" && req.method === "POST") {
      const auth = requireAuth(req.headers.get("Authorization"));
      return auth ?? upload(req);
    }
    if (path === "/gradio_api/queue/data" && req.method === "GET") {
      const auth = requireAuth(req.headers.get("Authorization"));
      if (auth) return auth;
      const sessionHash = url.searchParams.get("session_hash") ?? "";
      if (!sessionHash) return json({ detail: "session_hash required" }, 400);
      return sseResponse(sessionHash);
    }
    if (path === "/gradio_api/queue/join" && req.method === "POST") {
      const auth = requireAuth(req.headers.get("Authorization"));
      if (auth) return auth;
      let body: GradioSubmission;
      try {
        body = await req.json() as GradioSubmission;
      } catch {
        return json({ detail: "Invalid JSON body" }, 400);
      }
      const endpoint = getGradioEndpoint(Number(body.fn_index));
      if (!endpoint || !Array.isArray(body.data) || !body.session_hash) {
        return json({ detail: "Invalid Gradio submission" }, 422);
      }
      const abortController = new AbortController();
      const event: GradioEvent = {
        id: randomUUID(),
        sessionHash: body.session_hash,
        fnIndex: endpoint.id,
        origin: url.origin,
        signal: abortController.signal,
        abortController,
        messages: [],
        createdAt: Date.now(),
        done: false,
      };
      events.set(event.id, event);
      queueMicrotask(() => void runEvent(event, endpoint, body.data, executor));
      return json({ event_id: event.id });
    }
    if (path === "/gradio_api/cancel" && req.method === "POST") {
      const auth = requireAuth(req.headers.get("Authorization"));
      if (auth) return auth;
      const body = await req.json().catch(() => ({})) as {
        event_id?: string;
        session_hash?: string;
      };
      const candidate = body.event_id ? events.get(body.event_id) : undefined;
      const event =
        candidate && (!body.session_hash || candidate.sessionHash === body.session_hash)
          ? candidate
          : undefined;
      event?.abortController.abort();
      const cancelled = event?.taskId ? queue.cancel(event.taskId) : false;
      return json({ success: Boolean(event), task_cancelled: cancelled });
    }
    if (path === "/gradio_api/reset" && req.method === "POST") {
      const auth = requireAuth(req.headers.get("Authorization"));
      if (auth) return auth;
      const body = await req.json().catch(() => ({})) as { event_id?: string };
      if (body.event_id) events.delete(body.event_id);
      return json({ success: true });
    }
    if (path.startsWith("/gradio_api/heartbeat/") && req.method === "GET") {
      return new Response("data: {\"msg\":\"heartbeat\"}\n\n", {
        headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
      });
    }
    if (path.startsWith("/gradio_api/file=") && req.method === "GET") {
      const auth = requireAuth(req.headers.get("Authorization"));
      return auth ?? serveGradioFile(path.slice("/gradio_api/file=".length));
    }
    return null;
  };
}

export const handleGradioRequest = createGradioHandler();

export function shouldExpireGradioEvent(event: GradioEvent, cutoff: number): boolean {
  return event.done && (event.completedAt ?? event.createdAt) < cutoff;
}

export async function cleanupExpiredGradioState(now = Date.now()): Promise<void> {
  const cutoff = now - 60 * 60 * 1000;
  for (const [id, event] of events) {
    if (shouldExpireGradioEvent(event, cutoff)) events.delete(id);
  }
  await sweepOldChildDirs(
    join(config.tmpDir, "gradio-upload"),
    config.gradioUploadMaxAgeMs,
    now,
  );
}

const cleanupTimer = setInterval(() => {
  void cleanupExpiredGradioState();
}, 10 * 60 * 1000);
cleanupTimer.unref?.();
