import { z } from "zod";

/**
 * Public ACE-Step 1.5 request shape accepted from Python-backend frontends.
 *
 * Frontends vary between snake_case, camelCase, JSON, and multipart values,
 * so this boundary remains permissive. `mapAceStep15ToAceRequest` normalizes
 * it into the strict upstream C++ request below.
 */
export interface AceStep15Request {
  prompt?: unknown;
  caption?: unknown;
  lyrics?: unknown;
  task_type?: unknown;
  taskType?: unknown;
  model?: unknown;
  batch_size?: unknown;
  batchSize?: unknown;
  thinking?: unknown;
  audio_format?: unknown;
  audioFormat?: unknown;
  [field: string]: unknown;
}

export const aceRequestSchema = z.object({
  caption: z.string(),
  lyrics: z.string(),
  bpm: z.number().finite().int(),
  duration: z.number().finite().nonnegative(),
  keyscale: z.string(),
  timesignature: z.string(),
  vocal_language: z.string(),

  lm_batch_size: z.number().int().min(1).max(9),
  synth_batch_size: z.number().int().min(1).max(9),
  seed: z.number().finite().int(),

  lm_temperature: z.number().finite(),
  lm_cfg_scale: z.number().finite(),
  lm_top_p: z.number().finite(),
  lm_top_k: z.number().finite().int().nonnegative(),
  lm_negative_prompt: z.string(),
  use_cot_caption: z.boolean(),
  audio_codes: z.string(),

  inference_steps: z.number().finite().int().nonnegative(),
  guidance_scale: z.number().finite().nonnegative(),
  shift: z.number().finite().nonnegative(),
  dcw_scaler: z.number().finite(),
  dcw_high_scaler: z.number().finite(),
  dcw_mode: z.string().min(1),

  audio_cover_strength: z.number().finite(),
  cover_noise_strength: z.number().finite(),
  repainting_start: z.number().finite(),
  repainting_end: z.number().finite(),
  latent_shift: z.number().finite(),
  latent_rescale: z.number().finite(),
  custom_timesteps: z.string().optional(),

  task_type: z.enum([
    "text2music",
    "cover",
    "cover-nofsq",
    "repaint",
    "lego",
    "extract",
    "complete",
  ]),
  track: z.string(),
  solver: z.string().min(1),
  stork_substeps: z.number().finite().int().positive(),
  lm_mode: z.enum(["generate", "inspire", "format"]),
  output_format: z.enum(["mp3", "wav16", "wav24", "wav32"]),
  peak_clip: z.number().finite().int(),
  mp3_bitrate: z.number().finite().int().positive(),

  synth_model: z.string(),
  lm_model: z.string(),
  adapter: z.string(),
  adapter_scale: z.number().finite(),
  vae: z.string(),
});

/** Exact JSON contract parsed by current upstream acestep.cpp. */
export type AceRequest = z.infer<typeof aceRequestSchema>;

export interface AceRequestModelSelection {
  synthModel?: string;
  lmModel?: string;
  adapter?: string;
  adapterScale?: number;
  vae?: string;
}

/** Validate the final adapter output before it is written for a C++ subprocess. */
export function validateAceRequest(value: unknown): AceRequest {
  return aceRequestSchema.parse(value);
}
