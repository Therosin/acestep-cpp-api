import assert from "node:assert/strict";
import { Client } from "@gradio/client";
import { randomUUID } from "crypto";
import { mkdir, rm } from "fs/promises";
import { dirname, join } from "path";
import { config } from "../src/config";
import {
  closeGradioStreams,
  createGradioHandler,
  mapGradioGenerationOutputs,
  type GradioEvent,
  type NamedFunctionExecutor,
} from "../src/gradio";
import type { GradioEndpoint } from "../src/gradioContract";

const uploadedDirectories = new Set<string>();
const generatedAudioName = `gradio-integration-${randomUUID()}.wav`;
const generatedAudioPath = join(config.audioStorageDir, generatedAudioName);
let createSampleInputs: unknown[] = [];
let generationInputs: unknown[] = [];
let resolveCancellation: (() => void) | undefined;
const cancellationObserved = new Promise<void>((resolve) => {
  resolveCancellation = resolve;
});

const executor: NamedFunctionExecutor = async (
  endpoint: GradioEndpoint,
  data: unknown[],
  event: GradioEvent,
) => {
  if (endpoint.name === "load_random_simple_description") {
    return ["client-tested description", false, "en"];
  }
  if (endpoint.name === "create_sample") {
    createSampleInputs = data;
    return [
      "sample caption",
      "sample lyrics",
      120,
      30,
      "C Major",
      "en",
      "en",
      "4",
      false,
      {},
      true,
      true,
      false,
      "Sample created",
      {},
    ];
  }
  if (endpoint.name === "format_lyrics") {
    await new Promise<void>((resolve) => {
      if (event.signal.aborted) {
        resolve();
        return;
      }
      event.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    resolveCancellation?.();
    throw new Error("Cancelled");
  }
  if (endpoint.name === "generation_wrapper") {
    generationInputs = data;
    await mkdir(config.audioStorageDir, { recursive: true });
    await Bun.write(generatedAudioPath, "generated-audio");
    return mapGradioGenerationOutputs(event.origin, {
      task_id: "gradio-client-integration",
      status: 1,
      created_at: Date.now(),
      result: JSON.stringify([{
        file: `/v1/audio?path=${encodeURIComponent(`/${generatedAudioName}`)}`,
        wave: "",
        status: 1,
        create_time: Math.floor(Date.now() / 1000),
        env: "test",
        prompt: "file input test",
        lyrics: "",
        metas: { bpm: 120, duration: 30, genres: "", keyscale: "C Major", timesignature: "4" },
        generation_info: "integration fixture",
        seed_value: "42",
        lm_model: "",
        dit_model: "fixture",
      }]),
    });
  }
  return endpoint.outputs.map((output) => output.defaultValue ?? null);
};

const handleGradio = createGradioHandler(executor);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) =>
    (await handleGradio(request)) ?? new Response("Not Found", { status: 404 }),
});
const root = `http://127.0.0.1:${server.port}`;
let client: Client | undefined;
let succeeded = false;

try {
  client = await Client.connect(root);

  const info = await client.view_api();
  assert.deepEqual(Object.keys(info.named_endpoints), [
    "/generation_wrapper",
    "/create_sample",
    "/format_caption",
    "/format_lyrics",
    "/load_random_simple_description",
  ]);

  const random = await client.predict<unknown[]>("/load_random_simple_description", {});
  assert.deepEqual(random.data, ["client-tested description", false, "en"]);

  const sample = await client.predict<unknown[]>("/create_sample", {
    query: "dark synthwave",
    instrumental: true,
  });
  assert.equal(sample.data.length, 15);
  assert.deepEqual(sample.data.slice(0, 4), [
    "sample caption",
    "sample lyrics",
    120,
    30,
  ]);
  assert.equal(createSampleInputs.length, 7);
  assert.equal(createSampleInputs[0], "dark synthwave");
  assert.equal(createSampleInputs[1], true);

  const uploaded = await client.upload_files(root, [
    new File(["test-audio"], "reference.wav", { type: "audio/wav" }),
  ]);
  assert.equal(uploaded.error, undefined);
  assert.equal(uploaded.files?.length, 1);
  const directToken = uploaded.files![0]!;
  assert.match(directToken, /^gradio-upload\/[^/]+\/reference\.wav$/);
  uploadedDirectories.add(dirname(join(config.tmpDir, directToken)));
  const fileResponse = await fetch(
    `${root}/gradio_api/file=${encodeURIComponent(directToken)}`,
  );
  assert.equal(fileResponse.status, 200);
  assert.equal(await fileResponse.text(), "test-audio");

  const generation = await client.predict<unknown[]>("/generation_wrapper", {
    captions: "file input test",
    reference_audio: new File(["reference"], "input.wav", { type: "audio/wav" }),
  });
  assert.equal(generation.data.length, 55);
  assert.equal(generationInputs.length, 60);
  const generatedFiles = generation.data[8] as Array<{ url: string }>;
  assert.equal(generatedFiles.length, 1);
  const generatedResponse = await fetch(generatedFiles[0]!.url);
  assert.equal(generatedResponse.status, 200);
  assert.equal(await generatedResponse.text(), "generated-audio");
  const generatedFile = generationInputs[10] as { path: unknown };
  const automaticToken = String(generatedFile.path);
  assert.match(automaticToken, /^gradio-upload\/[^/]+\/input\.wav$/);
  uploadedDirectories.add(dirname(join(config.tmpDir, automaticToken)));

  const submission = client.submit("/format_lyrics", {
    caption: "unused",
    lyrics: "cancel me",
  });
  assert.ok(await submission.wait_for_id());
  await submission.cancel();
  await Promise.race([
    cancellationObserved,
    Bun.sleep(Number(process.env.ACESTEP_TEST_CANCEL_TIMEOUT_MS ?? 10_000)).then(() => {
      throw new Error("Gradio executor did not observe cancellation");
    }),
  ]);

  console.log("@gradio/client 2.2.0 integration passed");
  succeeded = true;
} finally {
  if (succeeded) console.error = () => {};
  if (client) client.closed = true;
  closeGradioStreams();
  server.stop(true);
  for (const directory of uploadedDirectories) {
    await rm(directory, { recursive: true, force: true });
  }
  await rm(generatedAudioPath, { force: true });
}

// Bun 1.1.43's fetch-event-stream keeps a reconnect timer after forced local
// server shutdown. This script is an isolated integration process, so exit
// explicitly after all assertions and filesystem cleanup have completed.
process.exit(0);
