// Experiment state machine. Plain JS (no React), so re-renders never touch it;
// the UI subscribes to it with useSyncExternalStore.
//
// The ESP stays "stupid": it handles one request at a time and replies. The
// website decides what to send next.
//
// Accuracy:
//   BEGIN_EXPERIMENT(exp=0)
//   repeat: INFERENCE_IMAGE(next image in the seeded permutation)
//           <- INFERENCE_RESULT   (website computes MNAE vs ground truth)
//   END_EXPERIMENT
//
// Latency/energy:
//   BEGIN_EXPERIMENT(exp=1)        ESP runs "fake inferences" (everything but
//           <- LATENCY_ENERGY_RESULT idle=true   (many)   the model)
//           <- START_IDLE_END      website averages those idle results into
//                                  startingIdlePower / startingAvgEnergy
//   repeat: SAMPLE_INFERENCE
//           <- LATENCY_ENERGY_RESULT idle=false
//   START_FINAL_IDLE
//           <- LATENCY_ENERGY_RESULT idle=true   (many)
//           <- FINAL_IDLE_END      averaged into endingIdlePower / endingAvgEnergy
//   END_EXPERIMENT
//
// The baselines are per fake inference: avgPower is the mean of each fake
// inference's avg power, energy is the mean energy of one fake inference, so
// they compare directly with the real inference data points.
//
// Results are written to results/<model>__<type>.json after every data point,
// so a crash or disconnect loses at most the image in flight.

import { MsgType, ExpType } from "./socket";
import {
  loadDataset,
  loadImageRGB,
  seededPermutation,
  computeMnae,
} from "./dataset";

export const ExperimentKind = Object.freeze({
  ACCURACY: "accuracy",
  LATENCY_ENERGY: "latency_energy",
});

// How long to wait for any single ESP reply before giving up. The idle
// baselines take ~10 s on the ESP, so this leaves plenty of margin.
const RESPONSE_TIMEOUT_MS = 30_000;

const IDLE_STATE = Object.freeze({
  running: false,
  starting: false, // true while begin() is validating / loading
  phase: "idle", // idle | startIdle | inferring | finalIdle
  experimentType: null,
  done: 0,
  total: 0,
  file: null,
  message: null, // last status line, e.g. "complete" or "stopped by user"
  error: null, // last error (validation or runtime)
});

export class ExperimentRunner {
  constructor() {
    this.state = IDLE_STATE;
    this.listeners = new Set();
    this.esp = null; // EspSocket
    this.log = () => {};
    this.onImage = () => {};
    this.runId = 0; // bumped on every begin/stop so stale async work is dropped
    this.timeout = null;
    this.saveChain = Promise.resolve();
  }

  // --- wiring --------------------------------------------------------------

  attach(esp, { log, onImage } = {}) {
    this.esp = esp;
    this.log = log ?? (() => {});
    this.onImage = onImage ?? (() => {});
  }

  subscribe = (fn) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = () => this.state;

  setState(patch) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  // --- start ---------------------------------------------------------------

  // settings: { numImages, modelType, experimentType, seed, mode }
  // mode: "error" (refuse if results exist) | "append" | "overwrite"
  // Returns true if the experiment started; on failure state.error says why.
  async begin(settings) {
    if (this.state.running || this.state.starting) return false;
    this.setState({ ...IDLE_STATE, starting: true, message: "starting…" });

    try {
      await this.prepare(settings);
    } catch (err) {
      return this.fail(err.message);
    } finally {
      if (this.state.starting) this.setState({ starting: false });
    }
    return true;
  }

  async prepare(settings) {
    const numImages = Number(settings.numImages);
    const modelType = String(settings.modelType ?? "").trim();
    const experimentType = settings.experimentType;
    const mode = settings.mode;
    const isAccuracy = experimentType === ExperimentKind.ACCURACY;

    if (!Number.isInteger(numImages) || numImages < 1) {
      throw new Error("num images must be a whole number ≥ 1");
    }
    if (!modelType) throw new Error("model type is required");
    if (!Object.values(ExperimentKind).includes(experimentType)) {
      throw new Error(`unknown experiment type: ${experimentType}`);
    }
    let seed = null;
    if (isAccuracy) {
      seed = Number(settings.seed);
      if (settings.seed === "" || !Number.isInteger(seed)) {
        throw new Error("evaluation set seed must be a whole number");
      }
    }
    if (this.esp?.status !== "connected") throw new Error("ESP32 is not connected");

    // Existing results for this model + experiment type.
    const res = await fetch(
      `/api/results?model=${encodeURIComponent(modelType)}&type=${experimentType}`,
    );
    const existing = res.ok ? await res.json() : null;
    if (!res.ok && res.status !== 404) throw new Error(`could not read stored results (HTTP ${res.status})`);

    let results;
    let appending = false;
    if (existing && mode === "error") {
      throw new Error(
        `results for "${modelType}" (${experimentType}) already exist with ` +
          `${existing.data?.length ?? 0} entries. Choose Append or Overwrite.`,
      );
    } else if (existing && mode === "append") {
      if (existing.experimentType !== experimentType) {
        throw new Error(
          `stored experiment type is ${existing.experimentType}, not ${experimentType}`,
        );
      }
      if (isAccuracy && existing.evaluationSetSeed !== seed) {
        throw new Error(
          `stored results used seed ${existing.evaluationSetSeed}; append needs the same seed`,
        );
      }
      const have = existing.data?.length ?? 0;
      if (have >= numImages) {
        throw new Error(
          `already have ${have} entries, which is ≥ num images (${numImages}). Nothing to append.`,
        );
      }
      results = { ...existing, data: existing.data ?? [], numImages };
      appending = true;
    } else {
      results = {
        modelType,
        experimentType,
        ...(isAccuracy ? { evaluationSetSeed: seed } : {}),
        numImages,
        data: [],
        ...(isAccuracy
          ? {}
          : {
              startingIdlePower: null,
              startingAvgEnergy: null,
              startingIdleSamples: 0,
              endingIdlePower: null,
              endingAvgEnergy: null,
              endingIdleSamples: 0,
            }),
      };
    }

    let order = null;
    let labels = null;
    if (isAccuracy) {
      const dataset = await loadDataset();
      if (numImages > dataset.indices.length) {
        throw new Error(
          `num images (${numImages}) is more than the ${dataset.indices.length} evaluation images available`,
        );
      }
      order = seededPermutation(dataset.indices, seed);
      labels = dataset.labels;
    }

    // Commit: from here on we are running.
    this.runId += 1;
    this.run = {
      id: this.runId,
      results,
      appending,
      isAccuracy,
      order,
      labels,
      backupOnFirstSave: !!existing && mode === "overwrite",
      idleSamples: [], // idle=true results collected during the current idle phase
    };
    this.setState({
      running: true,
      starting: false,
      experimentType,
      phase: isAccuracy ? "inferring" : "startIdle",
      done: results.data.length,
      total: numImages,
      file: null,
      error: null,
      message: appending
        ? `appending: ${results.data.length} → ${numImages}`
        : existing
          ? "overwriting previous results (old file kept as .bak.json)"
          : "running",
    });
    this.log(
      `[exp] begin ${experimentType} model=${modelType} n=${numImages}` +
        (isAccuracy ? ` seed=${seed}` : "") +
        (appending ? ` (append from ${results.data.length})` : ""),
    );

    await this.save();
    this.send({
      t: MsgType.BEGIN_EXPERIMENT,
      exp: isAccuracy ? ExpType.ACCURACY : ExpType.LATENCY_ENERGY,
    });

    if (isAccuracy) {
      await this.next();
    } else {
      this.armTimeout("START_IDLE_END");
    }
  }

  // --- the loop ------------------------------------------------------------

  async next() {
    const run = this.run;
    if (!run || run.id !== this.runId) return;
    const { results } = run;

    if (results.data.length >= results.numImages) {
      if (run.isAccuracy) return this.finish("complete");
      run.idleSamples = [];
      this.setState({ phase: "finalIdle" });
      this.send({ t: MsgType.START_FINAL_IDLE });
      this.armTimeout("FINAL_IDLE_END");
      return;
    }

    if (run.isAccuracy) {
      const imageIndex = run.order[results.data.length];
      let image;
      try {
        image = await loadImageRGB(imageIndex);
      } catch (err) {
        return this.stop(`could not load image ${imageIndex}: ${err.message}`, { error: true });
      }
      if (run.id !== this.runId) return; // stopped while loading
      run.pendingIndex = imageIndex;
      run.pendingImage = image;
      this.send({ t: MsgType.INFERENCE_IMAGE, dim: image.dim, img: image.bytes });
      this.armTimeout("INFERENCE_RESULT");
    } else {
      this.send({ t: MsgType.SAMPLE_INFERENCE });
      this.armTimeout("LATENCY_ENERGY_RESULT");
    }
  }

  // Called for every parsed ESP message. Returns true if it was an
  // experiment message (consumed here).
  handleMessage(msg) {
    const kinds = ["inferenceResult", "startIdleEnd", "finalIdleEnd", "latencyEnergyResult"];
    if (!kinds.includes(msg.type)) return false;

    const run = this.run;
    if (!this.state.running || !run) {
      this.log(`[exp] ignoring ${msg.type}: no experiment running`);
      return true;
    }
    const { results } = run;
    const phase = this.state.phase;

    switch (msg.type) {
      case "latencyEnergyResult": {
        if (msg.idle) {
          // Fake inferences: collected during the idle baselines, discarded otherwise.
          if (phase === "startIdle" || phase === "finalIdle") {
            run.idleSamples.push({ avgPower: msg.avgPower, energyUsed: msg.energyUsed });
            this.armTimeout(phase === "startIdle" ? "START_IDLE_END" : "FINAL_IDLE_END");
          }
          return true;
        }
        if (run.isAccuracy || phase !== "inferring") break;
        this.clearTimeout();
        results.data.push({
          modelInference: msg.modelInference,
          avgPower: msg.avgPower,
          energyUsed: msg.energyUsed,
          preprocessingTime: msg.preprocessingTime,
          cameraSnapshotFps: msg.cameraSnapshotFps,
        });
        this.setState({ done: results.data.length });
        this.save();
        this.next();
        return true;
      }

      case "inferenceResult": {
        if (!run.isAccuracy || phase !== "inferring" || run.pendingIndex == null) break;
        this.clearTimeout();
        const imageIndex = run.pendingIndex;
        const gt = run.labels[imageIndex];
        let mnae = null;
        if (msg.keypoints?.length === gt.length) {
          mnae = computeMnae(msg.keypoints, gt);
        } else {
          this.log(`[exp] image ${imageIndex}: expected ${gt.length} keypoints, got ${msg.keypoints?.length ?? 0}`);
        }
        results.data.push({ imageIndex, mnae });
        this.onImage({
          imageIndex,
          dim: run.pendingImage.dim,
          bytes: run.pendingImage.bytes,
          keypoints: msg.keypoints,
          groundTruth: gt,
        });
        run.pendingIndex = null;
        run.pendingImage = null;
        this.setState({ done: results.data.length });
        this.save();
        this.next();
        return true;
      }

      case "startIdleEnd": {
        if (run.isAccuracy || phase !== "startIdle") break;
        this.clearTimeout();
        const baseline = this.takeIdleBaseline(msg, "starting");
        // When appending, keep the original run's starting baseline. The ESP
        // still measures one each time; it doesn't know this is an append.
        if (!run.appending || results.startingIdlePower == null) {
          results.startingIdlePower = baseline.avgPower;
          results.startingAvgEnergy = baseline.avgEnergy;
          results.startingIdleSamples = baseline.samples;
        } else {
          this.log("[exp] appending: keeping the stored starting idle baseline");
        }
        this.setState({ phase: "inferring" });
        this.save();
        this.next();
        return true;
      }

      case "finalIdleEnd": {
        if (run.isAccuracy || phase !== "finalIdle") break;
        this.clearTimeout();
        const baseline = this.takeIdleBaseline(msg, "ending");
        results.endingIdlePower = baseline.avgPower;
        results.endingAvgEnergy = baseline.avgEnergy;
        results.endingIdleSamples = baseline.samples;
        this.finish("complete");
        return true;
      }
    }

    this.log(`[exp] unexpected ${msg.type} during phase "${phase}", ignored`);
    return true;
  }

  // Averages the idle=true results collected during this idle phase. If the
  // ESP sent none, falls back to the pwr/nrg on the *_IDLE_END message itself.
  takeIdleBaseline(endMsg, which) {
    const samples = this.run.idleSamples;
    this.run.idleSamples = [];
    if (samples.length === 0) {
      this.log(`[exp] no idle samples for the ${which} baseline; using the values on the end message`);
      return { avgPower: endMsg.avgPower ?? null, avgEnergy: endMsg.energy ?? null, samples: 0 };
    }
    const mean = (key) => samples.reduce((sum, s) => sum + s[key], 0) / samples.length;
    const out = { avgPower: mean("avgPower"), avgEnergy: mean("energyUsed"), samples: samples.length };
    this.log(
      `[exp] ${which} idle baseline: ${out.samples} samples, avgPower=${out.avgPower.toFixed(3)}, avgEnergy=${out.avgEnergy.toFixed(3)}`,
    );
    return out;
  }

  // --- stopping ------------------------------------------------------------

  // End button. Stops right away; a latency/energy run ended early skips the
  // final idle baseline.
  end() {
    if (!this.state.running) return;
    this.stop("stopped by user");
  }

  // The socket dropped. The ESP can't be told, so just save and stop.
  handleDisconnect() {
    if (!this.state.running) return;
    this.stop("ESP32 disconnected", { error: true, notifyEsp: false });
  }

  finish(reason) {
    this.stop(reason);
  }

  stop(reason, { error = false, notifyEsp = true } = {}) {
    if (!this.state.running) return;
    this.clearTimeout();
    this.runId += 1; // invalidate anything still in flight
    if (notifyEsp) this.send({ t: MsgType.END_EXPERIMENT });
    const done = this.run?.results.data.length ?? 0;
    this.save();
    this.log(`[exp] ${reason} (${done}/${this.state.total})`);
    this.setState({
      running: false,
      phase: "idle",
      message: `${reason} (${done}/${this.state.total})`,
      error: error ? reason : null,
    });
  }

  fail(reason) {
    this.log(`[exp] error: ${reason}`);
    this.setState({ ...IDLE_STATE, error: reason });
    return false;
  }

  // --- helpers -------------------------------------------------------------

  send(obj) {
    return this.esp?.send(obj) ?? false;
  }

  armTimeout(waitingFor) {
    this.clearTimeout();
    const id = this.runId;
    this.timeout = setTimeout(() => {
      if (id !== this.runId) return;
      this.stop(`no ${waitingFor} from ESP within ${RESPONSE_TIMEOUT_MS / 1000}s`, { error: true });
    }, RESPONSE_TIMEOUT_MS);
  }

  clearTimeout() {
    clearTimeout(this.timeout);
    this.timeout = null;
  }

  // Queues a write of the current results so writes land in order.
  save() {
    const run = this.run;
    if (!run) return this.saveChain;
    const body = JSON.stringify({ ...run.results, updatedAt: new Date().toISOString() });
    const backup = run.backupOnFirstSave;
    run.backupOnFirstSave = false;

    this.saveChain = this.saveChain.then(async () => {
      try {
        const res = await fetch(`/api/results${backup ? "?backup=1" : ""}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
        });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
        if (this.state.file !== out.file) this.setState({ file: out.file });
      } catch (err) {
        this.log(`[exp] failed to save results: ${err.message}`);
      }
    });
    return this.saveChain;
  }
}
