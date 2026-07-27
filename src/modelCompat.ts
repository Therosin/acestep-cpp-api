import { config } from "./config";
import { getActiveModelState, updateActiveModelState } from "./modelState";

function supportedTaskTypes(modelName: string): string[] {
  if (/turbo/i.test(modelName)) {
    return ["text2music", "cover", "cover-nofsq", "repaint"];
  }
  return ["text2music", "cover", "cover-nofsq", "repaint", "lego", "extract", "complete"];
}

/** ACE-Step 1.5-compatible model inventory returned by `GET /v1/models`. */
export function modelInventoryData() {
  const active = getActiveModelState();

  return {
    models: config.modelsList.map((name) => ({
      name,
      is_default: name === active.model,
      is_active: name === active.model,
      is_loaded: true,
      supported_task_types: supportedTaskTypes(name),
    })),
    default_model: active.model,
    lm_models: config.lmModelsList.map((name) => ({
      name,
      is_active: active.lmEnabled && name === active.lmModel,
      is_loaded: true,
    })),
    loaded_lm_model: active.lmEnabled ? active.lmModel : null,
    llm_initialized: active.lmEnabled,
  };
}

/** Update the process-wide defaults used by future model-less submissions. */
export function initModelResponse(body: Record<string, unknown>) {
  const active = updateActiveModelState(body);
  const inventory = modelInventoryData();
  return {
    message: "Active defaults updated for future model-less HTTP and Gradio submissions.",
    loaded_model: active.model,
    loaded_lm_model: active.lmEnabled ? active.lmModel : null,
    ...inventory,
  };
}
