// Server-only helpers for files on disk (used by the API routes).
import path from "node:path";

// datasets/evaluation_dataset/<res>x<res>/{images/, evaluation_mediapipe_relative_rotated.json}
// Every resolution has the same image indices; labels are in that resolution's pixels.
export const EVAL_DIR = path.join(process.cwd(), "datasets", "evaluation_dataset");
export const RESOLUTIONS = [96, 128, 160, 224];

// Parses ?res= (default 224); throws on anything not in RESOLUTIONS.
export function parseResolution(value) {
  const res = value == null || value === "" ? 224 : Number(value);
  if (!RESOLUTIONS.includes(res)) throw new Error(`unsupported resolution: ${value}`);
  return res;
}
export function imagesDir(res) {
  return path.join(EVAL_DIR, `${res}x${res}`, "images");
}
export function labelsFile(res) {
  return path.join(EVAL_DIR, `${res}x${res}`, "evaluation_mediapipe_relative_rotated.json");
}

export const RESULTS_DIR = path.join(process.cwd(), "results");

export const EXPERIMENT_TYPES = ["accuracy", "latency_energy"];

// Image files are named by their index in the labels JSON: 00000123.png.
export function imageFileName(index) {
  return `${String(index).padStart(8, "0")}.png`;
}

// Model type strings become part of a file name, so keep them to safe characters.
export function safeModelName(modelType) {
  return String(modelType).trim().replace(/[^A-Za-z0-9._-]/g, "_");
}

// results/<model>__<experimentType>.json
export function resultsFile(modelType, experimentType) {
  if (!EXPERIMENT_TYPES.includes(experimentType)) {
    throw new Error(`unknown experiment type: ${experimentType}`);
  }
  const name = safeModelName(modelType);
  if (!name || name === "." || name === "..") throw new Error("invalid model type");
  return path.join(RESULTS_DIR, `${name}__${experimentType}.json`);
}
