import { describe, expect, test } from "bun:test";
import {
  createGradioHandler,
  shouldExpireGradioEvent,
  type GradioEvent,
} from "../src/gradio";
import { config } from "../src/config";

function event(overrides: Partial<GradioEvent>): GradioEvent {
  const abortController = new AbortController();
  return {
    id: crypto.randomUUID(),
    sessionHash: "session",
    fnIndex: 0,
    origin: "http://localhost",
    signal: abortController.signal,
    abortController,
    messages: [],
    createdAt: 1,
    done: false,
    ...overrides,
  };
}

describe("Gradio lifecycle limits", () => {
  test("does not expire an old event while it is still active", () => {
    expect(shouldExpireGradioEvent(event({ createdAt: 1, done: false }), 100)).toBe(false);
    expect(shouldExpireGradioEvent(
      event({ createdAt: 1, completedAt: 50, done: true }),
      100,
    )).toBe(true);
  });

  test("rejects a declared oversized upload before parsing its body", async () => {
    const handler = createGradioHandler();
    const response = await handler(new Request("http://localhost/gradio_api/upload", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Length": String(config.gradioMaxUploadBytes + 1),
      },
    }));
    expect(response?.status).toBe(413);
  });
});
