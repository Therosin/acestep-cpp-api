import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

describe("config modelsList / defaultModel", () => {
  const envKeys = [
    "ACESTEP_MODELS",
    "ACESTEP_DEFAULT_MODEL",
    "ACESTEP_MODEL_MAP",
    "ACESTEP_MODELS_DIR",
    "ACESTEP_MODEL_PATH",
    "MODELS_DIR",
  ];

  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("ACESTEP_MODELS acts as a filter on ACESTEP_MODEL_MAP keys", async () => {
    process.env.ACESTEP_MODELS = "model-a,model-b";
    const { config } = await import("../src/config");
    expect(config.modelsList).toEqual(["model-a", "model-b"]);
  });

  test("ACESTEP_MODEL_MAP keys are returned when no ACESTEP_MODELS filter", async () => {
    delete process.env.ACESTEP_MODELS;
    process.env.ACESTEP_MODEL_MAP = JSON.stringify({
      turbo: "turbo.gguf",
      "turbo-shift3": "turbo-shift3.gguf",
    });
    const { config } = await import("../src/config");
    expect(config.modelsList).toEqual(["turbo", "turbo-shift3"]);
    delete process.env.ACESTEP_MODEL_MAP;
  });

  test("ACESTEP_MODELS filters ACESTEP_MODEL_MAP keys", async () => {
    process.env.ACESTEP_MODEL_MAP = JSON.stringify({
      "model-a": "a.gguf",
      "model-b": "b.gguf",
      "model-c": "c.gguf",
    });
    process.env.ACESTEP_MODELS = "model-a,model-c";
    const { config } = await import("../src/config");
    expect(config.modelsList).toEqual(["model-a", "model-c"]);
    delete process.env.ACESTEP_MODEL_MAP;
  });

  test("scans ACESTEP_MODELS_DIR for DiT models when no MODEL_MAP", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-turbo-Q8_0.gguf"), "");
    writeFileSync(join(dir, "acestep-5Hz-lm-4B-Q8_0.gguf"), "");
    writeFileSync(join(dir, "ignored.txt"), "");
    try {
      delete process.env.ACESTEP_MODEL_MAP;
      delete process.env.ACESTEP_MODELS;
      process.env.ACESTEP_MODELS_DIR = dir;
      const { config } = await import("../src/config");
      expect(config.modelsList).toEqual(["acestep-v15-turbo"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ACESTEP_MODELS filters discovered logical DiT names", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-base-Q8_0.gguf"), "");
    writeFileSync(join(dir, "acestep-v15-turbo-Q8_0.gguf"), "");
    try {
      delete process.env.ACESTEP_MODEL_MAP;
      process.env.ACESTEP_MODELS_DIR = dir;
      process.env.ACESTEP_MODELS = "acestep-v15-turbo";
      const { config } = await import("../src/config");
      expect(config.modelsList).toEqual(["acestep-v15-turbo"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scannedModelMap maps filenames to resolved paths", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-xl-sft-Q6_K.gguf"), "");
    try {
      delete process.env.ACESTEP_MODEL_MAP;
      process.env.ACESTEP_MODELS_DIR = dir;
      const { config } = await import("../src/config");
      const m = config.scannedModelMap;
      expect(Object.keys(m)).toEqual(["acestep-v15-xl-sft-Q6_K.gguf"]);
      expect(m["acestep-v15-xl-sft-Q6_K.gguf"]).toContain("acestep-v15-xl-sft-Q6_K.gguf");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scannedModelMap retains discovered filenames when MODEL_MAP is set", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-xl-sft-Q6_K.gguf"), "");
    try {
      process.env.ACESTEP_MODELS_DIR = dir;
      process.env.ACESTEP_MODEL_MAP = JSON.stringify({ turbo: "turbo.gguf" });
      const { config } = await import("../src/config");
      expect(config.scannedModelMap["acestep-v15-xl-sft-Q6_K.gguf"])
        .toContain("acestep-v15-xl-sft-Q6_K.gguf");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("defaults to logical base+turbo labels when no map, no dir, no ACESTEP_MODELS", async () => {
    delete process.env.ACESTEP_MODELS;
    delete process.env.ACESTEP_MODEL_MAP;
    delete process.env.ACESTEP_DEFAULT_MODEL;
    delete process.env.ACESTEP_MODELS_DIR;
    delete process.env.ACESTEP_MODEL_PATH;
    delete process.env.MODELS_DIR;
    const { config } = await import("../src/config");
    expect(config.modelsList).toEqual(["acestep-v15-base", "acestep-v15-turbo"]);
  });

  test("ACESTEP_DEFAULT_MODEL is used as the default model name", async () => {
    process.env.ACESTEP_DEFAULT_MODEL = "my-custom-model";
    const { config } = await import("../src/config");
    expect(config.defaultModel).toBe("my-custom-model");
  });

  test("first ACESTEP_MODEL_MAP key becomes defaultModel when ACESTEP_DEFAULT_MODEL is absent", async () => {
    delete process.env.ACESTEP_DEFAULT_MODEL;
    process.env.ACESTEP_MODEL_MAP = JSON.stringify({ "first-model": "a.gguf", "second-model": "b.gguf" });
    const { config } = await import("../src/config");
    expect(config.defaultModel).toBe("first-model");
    delete process.env.ACESTEP_MODEL_MAP;
  });

  test("preferred scanned DiT becomes defaultModel when no map and no explicit default", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-turbo-Q8_0.gguf"), "");
    try {
      delete process.env.ACESTEP_DEFAULT_MODEL;
      delete process.env.ACESTEP_MODEL_MAP;
      process.env.ACESTEP_MODELS_DIR = dir;
      const { config } = await import("../src/config");
      expect(config.defaultModel).toBe("acestep-v15-turbo");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("advertises unmapped discovered DiT GGUFs alongside logical aliases", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-turbo-Q8_0.gguf"), "");
    writeFileSync(join(dir, "acestep-v15-xl-sftturbo50-Q6_K.gguf"), "");
    try {
      delete process.env.ACESTEP_MODEL_MAP;
      process.env.ACESTEP_MODELS_DIR = dir;
      const { config } = await import("../src/config");
      expect(config.modelsList).toEqual([
        "acestep-v15-turbo",
        "acestep-v15-xl-sftturbo50-Q6_K.gguf",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("uses SFT as the default and base-capable task model when no base GGUF exists", async () => {
    const dir = join(tmpdir(), `acestep-test-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "acestep-v15-xl-sft-Q6_K.gguf"), "");
    writeFileSync(join(dir, "acestep-v15-turbo-Q8_0.gguf"), "");
    try {
      process.env.ACESTEP_MODELS_DIR = dir;
      const { config } = await import("../src/config");
      expect(config.modelsList).toEqual(["acestep-v15-sft", "acestep-v15-turbo"]);
      expect(config.defaultModel).toBe("acestep-v15-sft");
      expect(config.legoDitPath).toContain("acestep-v15-xl-sft-Q6_K.gguf");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("defaultModel falls back to 'acestep-v15-base' when nothing is configured (lego-safe)", async () => {
    delete process.env.ACESTEP_DEFAULT_MODEL;
    delete process.env.ACESTEP_MODEL_MAP;
    delete process.env.ACESTEP_MODELS_DIR;
    delete process.env.ACESTEP_MODEL_PATH;
    delete process.env.MODELS_DIR;
    const { config } = await import("../src/config");
    expect(config.defaultModel).toBe("acestep-v15-base");
  });
});
