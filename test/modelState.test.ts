import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "path";
import {
  INTERNAL_LM_ENABLED_FIELD,
  getActiveModelState,
  resetActiveModelState,
  snapshotModelSelection,
  updateActiveModelState,
} from "../src/modelState";

describe("active model defaults", () => {
  const saved = {
    map: process.env.ACESTEP_MODEL_MAP,
    defaultModel: process.env.ACESTEP_DEFAULT_MODEL,
    lm: process.env.ACESTEP_LM_MODEL,
  };

  beforeEach(() => {
    process.env.ACESTEP_MODEL_MAP = JSON.stringify({
      base: "base.gguf",
      turbo: "turbo.gguf",
    });
    process.env.ACESTEP_DEFAULT_MODEL = "base";
    process.env.ACESTEP_LM_MODEL = "lm-a.gguf";
    resetActiveModelState();
  });

  afterEach(() => {
    if (saved.map === undefined) delete process.env.ACESTEP_MODEL_MAP;
    else process.env.ACESTEP_MODEL_MAP = saved.map;
    if (saved.defaultModel === undefined) delete process.env.ACESTEP_DEFAULT_MODEL;
    else process.env.ACESTEP_DEFAULT_MODEL = saved.defaultModel;
    if (saved.lm === undefined) delete process.env.ACESTEP_LM_MODEL;
    else process.env.ACESTEP_LM_MODEL = saved.lm;
    resetActiveModelState();
  });

  test("starts from configured defaults", () => {
    expect(getActiveModelState()).toEqual({
      model: "base",
      lmModel: "lm-a.gguf",
      lmEnabled: true,
    });
  });

  test("init updates future defaults and can disable LM without forgetting selection", () => {
    updateActiveModelState({ model: "turbo", init_llm: false });
    expect(getActiveModelState()).toEqual({
      model: "turbo",
      lmModel: "lm-a.gguf",
      lmEnabled: false,
    });
  });

  test("rejects models not advertised by the proxy", () => {
    expect(() => updateActiveModelState({ model: "missing" })).toThrow('Unknown model "missing"');
  });

  test("snapshots active defaults and preserves explicit HTTP overrides", () => {
    const first = snapshotModelSelection({ prompt: "one" });
    updateActiveModelState({ model: "turbo", init_llm: false });
    const second = snapshotModelSelection({ prompt: "two" });
    const explicit = snapshotModelSelection({
      prompt: "three",
      model: "base",
      lm_model_path: join("somewhere", "lm-a.gguf"),
    });

    expect(first.model).toBe("base");
    expect(first.lm_model_path).toBe("lm-a.gguf");
    expect(first[INTERNAL_LM_ENABLED_FIELD]).toBe(true);
    expect(second.model).toBe("turbo");
    expect(second.lm_model_path).toBeUndefined();
    expect(second[INTERNAL_LM_ENABLED_FIELD]).toBe(false);
    expect(explicit.model).toBe("base");
    expect(explicit.lm_model_path).toBe(join("somewhere", "lm-a.gguf"));
    expect(explicit[INTERNAL_LM_ENABLED_FIELD]).toBe(true);
  });

  test("rejects unknown explicit task model selections before queueing", () => {
    expect(() => snapshotModelSelection({ model: "not-advertised" })).toThrow(
      'Unknown model "not-advertised"',
    );
    expect(() => snapshotModelSelection({ lm_model_path: "not-advertised.gguf" })).toThrow(
      'Unknown LM model "not-advertised.gguf"',
    );
  });
});
