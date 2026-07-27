import { basename } from "path";
import { config } from "./config";

export const INTERNAL_LM_ENABLED_FIELD = "__acestep_lm_enabled";

export interface ActiveModelState {
  model: string;
  lmModel: string | null;
  lmEnabled: boolean;
}

let state: ActiveModelState | undefined;

function initialState(): ActiveModelState {
  const lmModel = config.lmModelPath?.trim() ? basename(config.lmModelPath) : null;
  return {
    model: config.defaultModel,
    lmModel,
    lmEnabled: Boolean(lmModel),
  };
}

export function getActiveModelState(): ActiveModelState {
  if (!state) state = initialState();
  return { ...state };
}

function stringField(body: Record<string, unknown>, snake: string, camel: string): string | undefined {
  const value = body[snake] ?? body[camel];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function updateActiveModelState(body: Record<string, unknown>): ActiveModelState {
  const current = getActiveModelState();
  const requestedModel = stringField(body, "model", "model");
  const requestedLm = stringField(body, "lm_model_path", "lmModelPath");

  if (requestedModel && !config.modelsList.includes(requestedModel)) {
    throw new Error(`Unknown model "${requestedModel}". Available: ${config.modelsList.join(", ") || "(none)"}`);
  }

  let lmModel = current.lmModel;
  if (requestedLm) {
    const requestedName = basename(requestedLm);
    if (!config.lmModelsList.includes(requestedName)) {
      throw new Error(
        `Unknown LM model "${requestedLm}". Available: ${config.lmModelsList.join(", ") || "(none)"}`,
      );
    }
    lmModel = requestedName;
  }

  let lmEnabled = current.lmEnabled;
  const initLlm = body.init_llm ?? body.initLlm;
  if (typeof initLlm === "boolean") lmEnabled = initLlm;
  if (lmEnabled && !lmModel) {
    throw new Error("Cannot enable the LM because no LM GGUF is configured");
  }

  state = {
    model: requestedModel ?? current.model,
    lmModel,
    lmEnabled,
  };
  return getActiveModelState();
}

/**
 * Freeze process-wide defaults into a task at submission time.
 * Explicit per-request model and LM selections take precedence.
 */
export function snapshotModelSelection(body: Record<string, unknown>): Record<string, unknown> {
  const active = getActiveModelState();
  const snapshot = { ...body };
  const explicitModel = stringField(body, "model", "model");
  const explicitLm = stringField(body, "lm_model_path", "lmModelPath");

  if (explicitModel && !config.modelsList.includes(explicitModel)) {
    throw new Error(
      `Unknown model "${explicitModel}". Available: ${config.modelsList.join(", ") || "(none)"}`,
    );
  }
  if (explicitLm && !config.lmModelsList.includes(basename(explicitLm))) {
    throw new Error(
      `Unknown LM model "${explicitLm}". Available: ${config.lmModelsList.join(", ") || "(none)"}`,
    );
  }

  if (!explicitModel) snapshot.model = active.model;
  if (explicitLm) {
    snapshot[INTERNAL_LM_ENABLED_FIELD] = true;
  } else {
    snapshot[INTERNAL_LM_ENABLED_FIELD] = active.lmEnabled;
    if (active.lmEnabled && active.lmModel) snapshot.lm_model_path = active.lmModel;
  }
  return snapshot;
}

/** Test-only reset; production state naturally resets when the process restarts. */
export function resetActiveModelState(): void {
  state = undefined;
}
