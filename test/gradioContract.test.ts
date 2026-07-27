import { describe, expect, test } from "bun:test";
import {
  getGradioEndpoint,
  gradioApiInfo,
  gradioConfig,
  gradioEndpoints,
} from "../src/gradioContract";

describe("ACE-Step 1.5 Gradio contract", () => {
  test("publishes only the five supported named functions", () => {
    expect(gradioEndpoints.map((endpoint) => `/${endpoint.name}`)).toEqual([
      "/generation_wrapper",
      "/create_sample",
      "/format_caption",
      "/format_lyrics",
      "/load_random_simple_description",
    ]);
  });

  test("keeps pinned public input and output ordering", () => {
    const generation = getGradioEndpoint("/generation_wrapper")!;
    // The upstream callback has 65 inputs; Gradio hides five gr.State inputs
    // from named API callers, leaving these 60 public parameters.
    expect(generation.parameters).toHaveLength(60);
    expect(generation.parameters.map((parameter) => parameter.name)).toEqual([
      "captions",
      "lyrics",
      "bpm",
      "key_scale",
      "time_signature",
      "vocal_language",
      "inference_steps",
      "guidance_scale",
      "random_seed_checkbox",
      "seed",
      "reference_audio",
      "audio_duration",
      "batch_size_input",
      "src_audio",
      "text2music_audio_code_string",
      "repainting_start",
      "repainting_end",
      "instruction_display_gen",
      "audio_cover_strength",
      "cover_noise_strength",
      "task_type",
      "use_adg",
      "cfg_interval_start",
      "cfg_interval_end",
      "shift",
      "infer_method",
      "sampler_mode",
      "scheduler_type",
      "velocity_norm_threshold",
      "velocity_ema_factor",
      "custom_timesteps",
      "audio_format",
      "mp3_bitrate",
      "mp3_sample_rate",
      "lm_temperature",
      "think_checkbox",
      "lm_cfg_scale",
      "lm_top_k",
      "lm_top_p",
      "lm_negative_prompt",
      "use_cot_metas",
      "use_cot_caption",
      "use_cot_language",
      "constrained_decoding_debug",
      "allow_lm_batch",
      "auto_score",
      "auto_lrc",
      "score_scale",
      "lm_batch_chunk_size",
      "track_name",
      "complete_track_classes",
      "enable_normalization",
      "normalization_db",
      "fade_in_duration",
      "fade_out_duration",
      "latent_shift",
      "latent_rescale",
      "repaint_mode",
      "repaint_strength",
      "autogen_checkbox",
    ]);
    expect(generation.outputs).toHaveLength(55);
    expect(getGradioEndpoint("/create_sample")?.parameters).toHaveLength(7);
    expect(getGradioEndpoint("/create_sample")?.outputs).toHaveLength(15);
    expect(getGradioEndpoint("/format_caption")?.parameters).toHaveLength(10);
    expect(getGradioEndpoint("/format_caption")?.outputs).toHaveLength(8);
    expect(getGradioEndpoint("/format_lyrics")?.parameters).toHaveLength(10);
    expect(getGradioEndpoint("/format_lyrics")?.outputs).toHaveLength(8);
    expect(getGradioEndpoint("/load_random_simple_description")?.parameters).toHaveLength(0);
    expect(getGradioEndpoint("/load_random_simple_description")?.outputs).toHaveLength(3);
  });

  test("advertises the pinned queue protocol and matching function IDs", () => {
    const config = gradioConfig("http://127.0.0.1:7860");
    expect(config.version).toBe("6.2.0");
    expect(config.protocol).toBe("sse_v3");
    expect(config.api_prefix).toBe("/gradio_api");
    expect(config.dependencies.map((dependency) => [dependency.id, dependency.api_name])).toEqual([
      [0, "generation_wrapper"],
      [1, "create_sample"],
      [2, "format_caption"],
      [3, "format_lyrics"],
      [4, "load_random_simple_description"],
    ]);

    const info = gradioApiInfo();
    expect(Object.keys(info.named_endpoints)).toEqual([
      "/generation_wrapper",
      "/create_sample",
      "/format_caption",
      "/format_lyrics",
      "/load_random_simple_description",
    ]);
    expect(info.unnamed_endpoints).toEqual({});
  });
});
