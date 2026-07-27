import assert from "node:assert/strict";
import { Client } from "@gradio/client";
import { rm } from "fs/promises";
import { join, resolve } from "path";
import { config } from "../src/config";
import { isPathWithin } from "../src/paths";

const root = process.env.ACESTEP_TEST_API_URL ?? "http://127.0.0.1:8001";

try {
  const client = await Client.connect(root);

  const random = await client.predict<unknown[]>("/load_random_simple_description", {});
  assert.equal(random.data.length, 3);
  assert.ok(String(random.data[0]).trim());

  const sample = await client.predict<unknown[]>("/create_sample", {
    query: "a short energetic instrumental electronic track",
    instrumental: true,
    vocal_lang: "en",
  });
  assert.equal(sample.data.length, 15);
  assert.equal(typeof sample.data[0], "string");
  assert.ok(String(sample.data[0]).trim());

  const caption = await client.predict<unknown[]>("/format_caption", {
    caption: "warm analog synths and a steady electronic beat",
    lyrics: "",
    duration: 10,
  });
  assert.equal(caption.data.length, 8);
  assert.ok(String(caption.data[0]).trim());

  const lyrics = await client.predict<unknown[]>("/format_lyrics", {
    caption: "warm analog synths and a steady electronic beat",
    lyrics: "[Verse]\nNeon lights across the rain",
    duration: 10,
  });
  assert.equal(lyrics.data.length, 8);
  assert.ok(String(lyrics.data[0]).trim());

  const generation = await client.predict<unknown[]>("/generation_wrapper", {
    captions: "a short instrumental electronic pulse with warm synthesizers",
    lyrics: "",
    audio_duration: 10,
    batch_size_input: 1,
    inference_steps: 1,
    guidance_scale: 0,
    audio_format: "wav",
    think_checkbox: false,
    task_type: "text2music",
  });
  assert.equal(generation.data.length, 55);
  const files = generation.data[8] as Array<{ url?: string; path?: string }>;
  assert.ok(Array.isArray(files) && files.length > 0);
  assert.ok(files[0]?.url);

  const audio = await fetch(files[0]!.url!);
  assert.equal(audio.status, 200);
  assert.ok((await audio.arrayBuffer()).byteLength > 44);
  const token = String(files[0]!.path ?? "").replace(/^[/\\]+/, "");
  const localAudio = resolve(join(config.audioStorageDir, token.replace(/^audio[/\\]/, "")));
  if (token.startsWith("audio/") && isPathWithin(localAudio, config.audioStorageDir)) {
    await rm(localAudio, { force: true });
  }

  const cancellable = client.submit("/generation_wrapper", {
    captions: "a long evolving electronic soundscape",
    lyrics: "",
    audio_duration: 60,
    batch_size_input: 1,
    inference_steps: 50,
    guidance_scale: 0,
    audio_format: "wav",
    think_checkbox: false,
    task_type: "text2music",
  });
  assert.ok(await cancellable.wait_for_id());
  await Bun.sleep(250);
  await cancellable.cancel();

  let stopped = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    const statsResponse = await fetch(`${root}/v1/stats`);
    const stats = await statsResponse.json() as {
      data?: { jobs?: { running?: number; failed?: number } };
    };
    if ((stats.data?.jobs?.running ?? 0) === 0 && (stats.data?.jobs?.failed ?? 0) > 0) {
      stopped = true;
      break;
    }
    await Bun.sleep(100);
  }
  assert.ok(stopped, "cancelled C++ subprocess did not leave the running queue");

  console.log("all five runtime-backed Gradio functions and cancellation passed");
  client.closed = true;
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
