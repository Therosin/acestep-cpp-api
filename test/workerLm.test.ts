import { describe, expect, test } from "bun:test";
import { shouldRunAceLm, apiToRequestJson, requestNeedsAceLm } from "../src/worker";

describe("shouldRunAceLm", () => {
  const emptyReq = () => apiToRequestJson({ task_type: "text2music", thinking: false });

  test("text2music without thinking/format/sample is false", () => {
    const body = { task_type: "text2music", thinking: false };
    const req = apiToRequestJson(body);
    expect(shouldRunAceLm(body, req)).toBe(false);
  });

  test("thinking true is true", () => {
    const body = { task_type: "text2music", thinking: true };
    const req = apiToRequestJson(body);
    expect(shouldRunAceLm(body, req)).toBe(true);
  });

  test("lego with thinking false still needs LM when no audio codes", () => {
    const body = {
      task_type: "lego",
      thinking: false,
      prompt: "drums",
      track_name: "drums",
    };
    const req = apiToRequestJson(body);
    expect(shouldRunAceLm(body, req)).toBe(true);
  });

  test("repaint and cover skip LM under current upstream task rules", () => {
    for (const task_type of ["repaint", "cover"] as const) {
      const body = { task_type, thinking: false, prompt: "x" };
      const req = apiToRequestJson(body);
      expect(shouldRunAceLm(body, req)).toBe(false);
    }
  });

  test("skips LM when audio_codes already present on reqJson", () => {
    const body = { task_type: "lego", thinking: false };
    const req = { ...emptyReq(), audio_codes: "1,2,3" };
    expect(shouldRunAceLm(body, req)).toBe(false);
  });

  test("detects LM-required submissions before queueing", () => {
    expect(requestNeedsAceLm({ thinking: true })).toBe(true);
    expect(requestNeedsAceLm({ thinking: true, audio_code_string: "1,2,3" })).toBe(false);
    expect(requestNeedsAceLm({ task_type: "cover" })).toBe(false);
  });
});
