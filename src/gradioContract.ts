/**
 * Narrow public Gradio contract for the pinned ACE-Step 1.5 UI.
 *
 * This is deliberately not a generic Blocks schema. It contains only the
 * named functions used by ACE-Step Studio and compatible frontends.
 */

export type GradioValueType = "string" | "number" | "boolean" | "object" | "array";

export interface GradioParameter {
  name: string;
  type: GradioValueType;
  defaultValue?: unknown;
  component?: string;
  serializer?: string;
}

export interface GradioEndpoint {
  id: number;
  name: string;
  parameters: GradioParameter[];
  outputs: GradioParameter[];
  generator?: boolean;
}

const p = (
  name: string,
  type: GradioValueType,
  defaultValue?: unknown,
  component = type === "boolean" ? "Checkbox" : type === "number" ? "Number" : "Textbox",
  serializer = "JSONSerializable",
): GradioParameter => ({ name, type, defaultValue, component, serializer });

const audio = (name: string): GradioParameter =>
  p(name, "object", null, "Audio", "FileSerializable");

const json = (name: string, defaultValue: unknown = null): GradioParameter =>
  p(name, "object", defaultValue, "JSON", "JSONSerializable");

const generationParameters: GradioParameter[] = [
  p("captions", "string", ""),
  p("lyrics", "string", ""),
  p("bpm", "number", 0),
  p("key_scale", "string", ""),
  p("time_signature", "string", ""),
  p("vocal_language", "string", "en"),
  p("inference_steps", "number", 8),
  p("guidance_scale", "number", 7),
  p("random_seed_checkbox", "boolean", true),
  p("seed", "string", "-1"),
  audio("reference_audio"),
  p("audio_duration", "number", -1),
  p("batch_size_input", "number", 1),
  audio("src_audio"),
  p("text2music_audio_code_string", "string", ""),
  p("repainting_start", "number", 0),
  p("repainting_end", "number", -1),
  p("instruction_display_gen", "string", ""),
  p("audio_cover_strength", "number", 1),
  p("cover_noise_strength", "number", 0),
  p("task_type", "string", "text2music"),
  p("use_adg", "boolean", false),
  p("cfg_interval_start", "number", 0),
  p("cfg_interval_end", "number", 1),
  p("shift", "number", 3),
  p("infer_method", "string", "ode"),
  p("sampler_mode", "string", "euler"),
  p("scheduler_type", "string", "linear"),
  p("velocity_norm_threshold", "number", 0),
  p("velocity_ema_factor", "number", 0),
  p("custom_timesteps", "string", ""),
  p("audio_format", "string", "mp3"),
  p("mp3_bitrate", "string", "128k"),
  p("mp3_sample_rate", "number", 48000),
  p("lm_temperature", "number", 0.85),
  p("think_checkbox", "boolean", false),
  p("lm_cfg_scale", "number", 2),
  p("lm_top_k", "number", 0),
  p("lm_top_p", "number", 0.9),
  p("lm_negative_prompt", "string", "NO USER INPUT"),
  p("use_cot_metas", "boolean", false),
  p("use_cot_caption", "boolean", false),
  p("use_cot_language", "boolean", false),
  p("constrained_decoding_debug", "boolean", false),
  p("allow_lm_batch", "boolean", true),
  p("auto_score", "boolean", false),
  p("auto_lrc", "boolean", true),
  p("score_scale", "number", 0.5),
  p("lm_batch_chunk_size", "number", 8),
  p("track_name", "string", ""),
  p("complete_track_classes", "array", [], "JSON"),
  p("enable_normalization", "boolean", true),
  p("normalization_db", "number", -1),
  p("fade_in_duration", "number", 0),
  p("fade_out_duration", "number", 0),
  p("latent_shift", "number", 0),
  p("latent_rescale", "number", 1),
  p("repaint_mode", "string", "balanced"),
  p("repaint_strength", "number", 0.5),
  p("autogen_checkbox", "boolean", false),
];

const numbered = (prefix: string, count: number, component = "JSON", serializer = "JSONSerializable") =>
  Array.from({ length: count }, (_, i) => p(`${prefix}_${i + 1}`, "object", null, component, serializer));

const generationOutputs: GradioParameter[] = [
  ...numbered("generated_audio", 8, "Audio", "FileSerializable"),
  p("generated_audio_batch", "array", [], "Files", "FileSerializable"),
  p("generation_info", "string", ""),
  p("status_output", "string", ""),
  p("seed", "string", "-1"),
  ...numbered("score_display", 8),
  ...numbered("codes_display", 8),
  ...numbered("details_accordion", 8),
  ...numbered("lrc_display", 8),
  json("lm_metadata_state"),
  json("is_format_caption_state", false),
  json("current_batch_index", 0),
  json("total_batches", 1),
  json("batch_queue", []),
  json("generation_params_state", {}),
  json("batch_indicator"),
  json("prev_batch_btn"),
  json("next_batch_btn"),
  p("next_batch_status", "string", ""),
  json("restore_params_btn"),
];

const formatParameters = [
  p("caption", "string", ""),
  p("lyrics", "string", ""),
  p("bpm", "number", 0),
  p("duration", "number", -1),
  p("key_scale", "string", ""),
  p("time_sig", "string", ""),
  p("temp", "number", 0.85),
  p("top_k", "number", 0),
  p("top_p", "number", 0.9),
  p("debug", "boolean", false),
];

export const gradioEndpoints: GradioEndpoint[] = [
  {
    id: 0,
    name: "generation_wrapper",
    parameters: generationParameters,
    outputs: generationOutputs,
    generator: true,
  },
  {
    id: 1,
    name: "create_sample",
    parameters: [
      p("query", "string", ""),
      p("instrumental", "boolean", false),
      p("vocal_lang", "string", "en"),
      p("temp", "number", 0.85),
      p("top_k", "number", 0),
      p("top_p", "number", 0.9),
      p("debug", "boolean", false),
    ],
    outputs: [
      p("captions", "string", ""),
      p("lyrics", "string", ""),
      p("bpm", "number", 0),
      p("audio_duration", "number", -1),
      p("key_scale", "string", ""),
      p("vocal_language", "string", "en"),
      p("simple_vocal_language", "string", "en"),
      p("time_signature", "string", ""),
      p("instrumental_checkbox", "boolean", false),
      json("generate_btn"),
      p("simple_sample_created", "boolean", true),
      p("think_checkbox", "boolean", true),
      p("is_format_caption_state", "boolean", false),
      p("status_output", "string", ""),
      json("generation_mode"),
    ],
  },
  {
    id: 2,
    name: "format_caption",
    parameters: formatParameters,
    outputs: [
      p("captions", "string", ""),
      p("bpm", "number", 0),
      p("audio_duration", "number", -1),
      p("key_scale", "string", ""),
      p("vocal_language", "string", "en"),
      p("time_signature", "string", ""),
      p("is_format_caption_state", "boolean", true),
      p("status_output", "string", ""),
    ],
  },
  {
    id: 3,
    name: "format_lyrics",
    parameters: formatParameters,
    outputs: [
      p("lyrics", "string", ""),
      p("bpm", "number", 0),
      p("audio_duration", "number", -1),
      p("key_scale", "string", ""),
      p("vocal_language", "string", "en"),
      p("time_signature", "string", ""),
      p("is_format_caption_state", "boolean", false),
      p("status_output", "string", ""),
    ],
  },
  {
    id: 4,
    name: "load_random_simple_description",
    parameters: [],
    outputs: [
      p("description", "string", ""),
      p("instrumental", "boolean", false),
      p("vocal_language", "string", "unknown"),
    ],
  },
];

const endpointById = new Map(gradioEndpoints.map((endpoint) => [endpoint.id, endpoint]));
const endpointByName = new Map(gradioEndpoints.map((endpoint) => [endpoint.name, endpoint]));

export function getGradioEndpoint(idOrName: number | string): GradioEndpoint | undefined {
  if (typeof idOrName === "number") return endpointById.get(idOrName);
  return endpointByName.get(idOrName.replace(/^\//, ""));
}

function apiData(item: GradioParameter) {
  return {
    label: item.name,
    parameter_name: item.name,
    parameter_default: item.defaultValue,
    parameter_has_default: Object.prototype.hasOwnProperty.call(item, "defaultValue"),
    type: {
      type: item.type === "object" ? "object" : item.type,
      description: item.type,
    },
    component: item.component ?? "JSON",
    example_input: item.defaultValue,
    python_type: { type: item.type, description: item.type },
    serializer: item.serializer ?? "JSONSerializable",
  };
}

/** Gradio `/info` response. A fresh object is returned because clients may mutate it. */
export function gradioApiInfo() {
  const named_endpoints: Record<string, unknown> = {};
  for (const endpoint of gradioEndpoints) {
    named_endpoints[`/${endpoint.name}`] = {
      parameters: endpoint.parameters.map(apiData),
      returns: endpoint.outputs.map(apiData),
      type: { generator: endpoint.generator === true, cancel: false },
    };
  }
  return { named_endpoints, unnamed_endpoints: {} };
}

/** Minimal Gradio 6.2 config consumed by `@gradio/client` 2.2.0. */
export function gradioConfig(root: string) {
  let componentId = 0;
  const components: Array<Record<string, unknown>> = [];
  const dependencies = gradioEndpoints.map((endpoint) => {
    const inputs = endpoint.parameters.map((parameter) => {
      const id = componentId++;
      components.push({
        id,
        type: (parameter.component ?? "JSON").toLowerCase(),
        props: { label: parameter.name, value: parameter.defaultValue, visible: true },
        component_class_id: parameter.component ?? "JSON",
        key: null,
      });
      return id;
    });
    const outputs = endpoint.outputs.map((output) => {
      const id = componentId++;
      components.push({
        id,
        type: (output.component ?? "JSON").toLowerCase(),
        props: { label: output.name, value: output.defaultValue, visible: true },
        component_class_id: output.component ?? "JSON",
        key: null,
      });
      return id;
    });
    return {
      id: endpoint.id,
      targets: [],
      inputs,
      outputs,
      backend_fn: true,
      js: null,
      scroll_to_output: false,
      trigger: "api",
      max_batch_size: 1,
      show_progress: "full",
      show_progress_on: null,
      frontend_fn: null,
      queue: true,
      every: null,
      batch: false,
      api_name: endpoint.name,
      cancels: [],
      types: { generator: endpoint.generator === true, cancel: false },
      collects_event_data: false,
      trigger_mode: "once",
      api_visibility: "public",
      connection: "sse",
    };
  });

  return {
    version: "6.2.0",
    api_prefix: "/gradio_api",
    app_id: "acestep-cpp-api",
    analytics_enabled: false,
    connect_heartbeat: false,
    dev_mode: false,
    vibe_mode: false,
    auth_message: "",
    components,
    css: null,
    js: null,
    head: null,
    dependencies,
    enable_queue: true,
    show_error: true,
    layout: {},
    mode: "blocks",
    root,
    root_url: root,
    theme: "default",
    title: "ACE-Step 1.5 C++ Compatibility API",
    space_id: null,
    is_space: false,
    is_colab: false,
    footer_links: [],
    stylesheets: [],
    current_page: "",
    page: {},
    pages: [],
    protocol: "sse_v3",
    username: null,
  };
}
