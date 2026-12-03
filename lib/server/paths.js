// Server-only helpers for files on disk (used by the API routes).
import path from "node:path";

export const DATASET_DIR = path.join(process.cwd(), "dataset");
export const IMAGES_DIR = path.join(DATASET_DIR, "images");
export const LABELS_FILE = path.join(DATASET_DIR, "evaluation_mediapipe_relative_rotated.json");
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
