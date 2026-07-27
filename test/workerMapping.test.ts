import { describe, expect, test } from "bun:test";
import { apiToRequestJson } from "../src/worker";
import { aceRequestSchema } from "../src/aceRequest";

describe("apiToRequestJson ACE-Step API → acestep.cpp mapping", () => {
  test("empty prompt does not hide caption (multipart / FormData)", () => {
    const req = apiToRequestJson({
      task_type: "lego",
      prompt: "",
      caption: "breakbeat drums",
      track_name: "drums",
    });
    expect(req.caption).toBe("breakbeat drums");
  });

  test("lego defaults match the acestep.cpp lego profile", () => {
    const req = apiToRequestJson({
      task_type: "lego",
      track_name: "drums",
      prompt: "x",
    });
    expect(req.inference_steps).toBe(50);
    expect(req.guidance_scale).toBe(1.0);
    expect(req.shift).toBe(1.0);
  });

  test("lego preserves explicit client diffusion params", () => {
    const req = apiToRequestJson({
      task_type: "lego",
      track_name: "drums",
      prompt: "x",
      inference_steps: 12,
      guidance_scale: 2.5,
      shift: 2,
    });
    expect(req.inference_steps).toBe(12);
    expect(req.guidance_scale).toBe(2.5);
    expect(req.shift).toBe(2);
  });

  test("text2music keeps client guidance (not lego)", () => {
    const req = apiToRequestJson({
      task_type: "text2music",
      prompt: "x",
      guidance_scale: 7,
      shift: 3,
    });
    expect(req.guidance_scale).toBe(7);
    expect(req.shift).toBe(3);
  });

  test("maps frontend aliases to the current upstream AceRequest schema", () => {
    const req = apiToRequestJson(
      {
        task_type: "cover",
        prompt: "ambient reinterpretation",
        batch_size: 3,
        audio_format: "wav",
        track_name: "guitar",
        timesteps: "1,0.5,0",
        infer_method: "euler",
      },
      {
        synthModel: "acestep-v15-turbo-Q8_0.gguf",
        lmModel: "acestep-5Hz-lm-4B-Q8_0.gguf",
      },
    );

    expect(aceRequestSchema.safeParse(req).success).toBe(true);
    expect(req.lm_batch_size).toBe(1);
    expect(req.synth_batch_size).toBe(3);
    expect(req.output_format).toBe("wav16");
    expect(req.track).toBe("guitar");
    expect(req.custom_timesteps).toBe("1,0.5,0");
    expect(req.solver).toBe("euler");
    expect(req.synth_model).toBe("acestep-v15-turbo-Q8_0.gguf");
  });

  test("uses LM batching without multiplying synth outputs", () => {
    const req = apiToRequestJson({
      task_type: "text2music",
      prompt: "x",
      thinking: true,
      batch_size: 4,
    });

    expect(req.lm_batch_size).toBe(4);
    expect(req.synth_batch_size).toBe(1);
  });

  test("parses multipart boolean strings before validating AceRequest", () => {
    const req = apiToRequestJson({
      task_type: "text2music",
      prompt: "x",
      use_cot_caption: "false",
    });
    expect(req.use_cot_caption).toBe(false);
  });

  test("rejects values that cannot be represented by AceRequest", () => {
    expect(() =>
      apiToRequestJson({
        task_type: "text2music",
        prompt: "x",
        inference_steps: "not-a-number",
      })
    ).toThrow();
  });
});
