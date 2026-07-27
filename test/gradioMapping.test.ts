import { describe, expect, test } from "bun:test";
import { mapGradioGenerationBody } from "../src/gradio";
import { getGradioEndpoint } from "../src/gradioContract";

const endpoint = getGradioEndpoint("/generation_wrapper")!;

function input(overrides: Record<string, unknown> = {}): unknown[] {
  return endpoint.parameters.map((parameter) =>
    Object.prototype.hasOwnProperty.call(overrides, parameter.name)
      ? overrides[parameter.name]
      : parameter.defaultValue
  );
}

describe("Gradio generation adapter", () => {
  test("maps public named inputs into the shared ACE-Step request boundary", () => {
    const body = mapGradioGenerationBody(endpoint, input({
      captions: "dream pop",
      lyrics: "[Verse]\nHello",
      random_seed_checkbox: false,
      seed: "42",
      audio_duration: -1,
      batch_size_input: 3,
      infer_method: "ode",
      sampler_mode: "euler",
      use_cot_metas: true,
    }));

    expect(body).toMatchObject({
      prompt: "dream pop",
      lyrics: "[Verse]\nHello",
      use_random_seed: false,
      seed: "42",
      audio_duration: 0,
      batch_size: 3,
      solver: "euler",
      use_cot_caption: true,
    });
  });

  test("rejects requested Python-only behavior instead of silently ignoring it", () => {
    const unsupported: Array<[string, unknown]> = [
      ["auto_score", true],
      ["scheduler_type", "karras"],
      ["velocity_norm_threshold", 2],
      ["velocity_ema_factor", 0.1],
      ["use_adg", true],
      ["cfg_interval_start", 0.2],
      ["cfg_interval_end", 0.8],
      ["mp3_sample_rate", 44_100],
      ["complete_track_classes", ["drums"]],
      ["enable_normalization", false],
      ["normalization_db", -6],
      ["fade_in_duration", 1],
      ["fade_out_duration", 1],
      ["repaint_mode", "aggressive"],
      ["repaint_strength", 0.8],
      ["autogen_checkbox", true],
      ["constrained_decoding_debug", true],
      ["allow_lm_batch", false],
      ["lm_batch_chunk_size", 4],
      ["instruction_display_gen", "Use a custom Python-only instruction"],
    ];

    for (const [name, value] of unsupported) {
      expect(() => mapGradioGenerationBody(endpoint, input({ [name]: value }))).toThrow();
    }
  });
});
