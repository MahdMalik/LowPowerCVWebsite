// Experiment state machine. Plain JS (no React), so re-renders never touch it;
// the UI subscribes to it with useSyncExternalStore.
//
// The ESP stays "stupid": it handles one request at a time and replies. The
// website decides what to send next.
//
// Accuracy:
//   BEGIN_EXPERIMENT(exp=0)
//   repeat: INFERENCE_IMAGE(next image in the seeded permutation)
//           <- INFERENCE_RESULT   (website computes MNAE and PCK vs ground truth;
//                                  data point: { imageIndex, mnae, pck10, pck20, pred })
//   END_EXPERIMENT
//
// Latency/energy:
//   BEGIN_EXPERIMENT(exp=1)        ESP runs "fake inferences" (everything but
//           <- LATENCY_ENERGY_RESULT idle=true   (many)   the model)
//           <- START_IDLE_END      website averages those idle results into
//                                  startingIdlePower / startingAvgEnergy
//   warm-up: SAMPLE_INFERENCE x warmup   results kept in warmupData, not in data
//           <- LATENCY_ENERGY_RESULT idle=false        (excluded from the summary)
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
// Results file (results/<model>__<type>.json):
//   { modelType, experimentType, evaluationSetSeed?, numImages,
//     sessions: [            one entry per Begin (the original run + each append)
//       { session, startedAt, endedAt, endReason, target,
//         data: [...],       this session's data points
//         summary,           stats over this session only
//         // latency/energy only:
//         startingIdlePower, startingIdlePowerStd, startingAvgEnergy,
//         startingAvgEnergyStd, startingIdleSamples, startingIdleData: [...],
//         endingIdlePower, endingIdlePowerStd, endingAvgEnergy,
//         endingAvgEnergyStd, endingIdleSamples, endingIdleData: [...],
//         warmupInferences, warmupData: [...],
//         modelPeakMemoryKB,     peak model RAM reported by the ESP
//         modelMemory: { peakRamKB, activationArenaKB, persistentArenaKB,
//           peakTensorKB, peakOp, peakOpName, peakTensors: [{name, bytes, shape}] } } ],
//     summary }              stats over all sessions pooled, plus betweenSessions
//
// The file is written after every data point, so a crash or disconnect loses
// at most the image in flight. Both summaries are computed only when the
// experiment ends.

import { MsgType, ExpType } from "./socket";
import {
  RESOLUTIONS,
  loadDataset,
  loadImageRGB,
  seededPermutation,
  computeMnae,
  computePck,
} from "./dataset";
import { stats, summarizeSession, summarizeOverall } from "./metrics";

// Total data points across all sessions.
function totalDone(results) {
  return results.sessions.reduce((n, s) => n + (s.data?.length ?? 0), 0);
}

// Files written before sessions existed had one flat `data` array. Wrap it in
// a single session so they can still be appended to.
function migrate(existing) {
  if (Array.isArray(existing.sessions)) return existing;
  const {
    data = [], warmupData, warmupInferences, summary: _s,
    startingIdlePower, startingAvgEnergy, startingIdleSamples,
    endingIdlePower, endingAvgEnergy, endingIdleSamples,
    ...rest
  } = existing;
  const session = { session: 1, startedAt: null, endedAt: existing.updatedAt ?? null, endReason: null, data };
  if (existing.experimentType === "latency_energy") {
    Object.assign(session, {
      startingIdlePower: startingIdlePower ?? null,
      startingAvgEnergy: startingAvgEnergy ?? null,
      startingIdleSamples: startingIdleSamples ?? 0,
      endingIdlePower: endingIdlePower ?? null,
      endingAvgEnergy: endingAvgEnergy ?? null,
      endingIdleSamples: endingIdleSamples ?? 0,
      warmupInferences: warmupInferences ?? 0,
      warmupData: warmupData ?? [],
    });
  }
  return { ...rest, sessions: [session] };
}

export const ExperimentKind = Object.freeze({
  ACCURACY: "accuracy",
  LATENCY_ENERGY: "latency_energy",
});

// How long to wait for any single ESP reply before giving up. An idle
// baseline as a whole can take much longer (15 simulated inferences ≈ 40 s),
// but the wait is re-armed by every idle sample it sends, so this only has to
// cover the gap between two messages (~2.7 s per inference).
const RESPONSE_TIMEOUT_MS = 30_000;

const IDLE_STATE = Object.freeze({
  running: false,
  starting: false, // true while begin() is validating / loading
  phase: "idle", // idle | startIdle | warmup | inferring | finalIdle
  experimentType: null,
  done: 0,
  total: 0, // num images for the whole experiment
  target: 0, // where this session stops (< total when it's a checkpoint)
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

  // settings: { numImages, checkpoint, modelType, experimentType, seed, warmup, resolution, mode }
  // checkpoint: optional; how many data points this session adds before it
  // stops, leaving an incomplete experiment to append to later. Blank = run
  // all the way to numImages.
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
    let checkpoint = null;
    if (settings.checkpoint != null && String(settings.checkpoint).trim() !== "") {
      checkpoint = Number(settings.checkpoint);
      if (!Number.isInteger(checkpoint) || checkpoint < 1) {
        throw new Error("num this checkpoint must be a whole number ≥ 1, or blank for all");
      }
    }
    if (!modelType) throw new Error("model type is required");
    if (!Object.values(ExperimentKind).includes(experimentType)) {
      throw new Error(`unknown experiment type: ${experimentType}`);
    }
    // Warm-up inferences (latency/energy only): run before the measured ones
    // and excluded from data and the summary. Counted in inferences, not
    // seconds, since one inference can take longer than a second.
    let warmup = 0;
    if (!isAccuracy) {
      warmup = Number(settings.warmup ?? 0);
      if (!Number.isInteger(warmup) || warmup < 0) {
        throw new Error("warm-up inferences must be a whole number ≥ 0");
      }
    }
    let seed = null;
    let resolution = null;
    if (isAccuracy) {
      seed = Number(settings.seed);
      if (settings.seed === "" || !Number.isInteger(seed)) {
        throw new Error("evaluation set seed must be a whole number");
      }
      // Which datasets/evaluation_dataset/<res>x<res> set to send.
      resolution = Number(settings.resolution ?? 224);
      if (!RESOLUTIONS.includes(resolution)) {
        throw new Error(`input resolution must be one of ${RESOLUTIONS.join(", ")}`);
      }
    }
    if (this.esp?.status !== "connected") throw new Error("ESP32 is not connected");

    // Let any saves from the previous run land first, so we read the final file.
    await this.saveChain;

    // Existing results for this model + experiment type.
    const res = await fetch(
      `/api/results?model=${encodeURIComponent(modelType)}&type=${experimentType}`,
    );
    const existing = res.ok ? migrate(await res.json()) : null;
    if (!res.ok && res.status !== 404) throw new Error(`could not read stored results (HTTP ${res.status})`);

    let results;
    let appending = false;
    if (existing && mode === "error") {
      throw new Error(
        `results for "${modelType}" (${experimentType}) already exist with ` +
          `${totalDone(existing)} entries. Choose Append or Overwrite.`,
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
      // Files from before resolutions existed were all 224x224.
      const storedRes = existing.inputResolution ?? 224;
      if (isAccuracy && storedRes !== resolution) {
        throw new Error(
          `stored results used ${storedRes}x${storedRes} input; append needs the same resolution`,
        );
      }
      const have = totalDone(existing);
      if (have >= numImages) {
        throw new Error(
          `already have ${have} entries, which is ≥ num images (${numImages}). Nothing to append.`,
        );
      }
      // Drop the old overall summary; it's recomputed over all sessions when this run ends.
      const { summary: _oldSummary, ...rest } = existing;
      // The model name decides which file gets saved, so it must be the one
      // that was typed (the file just read), never a different name stored
      // inside it (e.g. a file copied or renamed by hand).
      if (existing.modelType !== modelType) {
        this.log(`[exp] file stored model "${existing.modelType}"; using "${modelType}" so it saves back to the same file`);
      }
      results = {
        ...rest,
        modelType,
        numImages,
        ...(isAccuracy ? { inputResolution: resolution } : {}),
      };
      appending = true;
    } else {
      results = {
        modelType,
        experimentType,
        ...(isAccuracy ? { evaluationSetSeed: seed, inputResolution: resolution } : {}),
        numImages,
        sessions: [],
      };
    }

    // This session runs from what's already stored up to `target`.
    const startAt = totalDone(results);
    const target = checkpoint == null ? numImages : Math.min(numImages, startAt + checkpoint);

    // Every Begin is a new session, appends included.
    const session = {
      session: results.sessions.length + 1,
      startedAt: new Date().toISOString(),
      endedAt: null,
      endReason: null,
      target, // total data points (all sessions) this session was set to reach
      data: [],
      ...(isAccuracy
        ? {}
        : {
            startingIdlePower: null,
            startingIdlePowerStd: null,
            startingAvgEnergy: null,
            startingAvgEnergyStd: null,
            startingIdleSamples: 0,
            startingIdleData: [],
            endingIdlePower: null,
            endingIdlePowerStd: null,
            endingAvgEnergy: null,
            endingAvgEnergyStd: null,
            endingIdleSamples: 0,
            endingIdleData: [],
            warmupInferences: warmup,
            warmupData: [],
          }),
    };
    results.sessions = [...results.sessions, session];

    let order = null;
    let labels = null;
    if (isAccuracy) {
      const dataset = await loadDataset(resolution);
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
      session,
      isAccuracy,
      order,
      labels,
      resolution,
      backupOnFirstSave: !!existing && mode === "overwrite",
      idleSamples: [], // idle=true results collected during the current idle phase
      warmupLeft: warmup,
      target,
    };
    this.setState({
      running: true,
      starting: false,
      experimentType,
      phase: isAccuracy ? "inferring" : "startIdle",
      done: startAt,
      total: numImages,
      target,
      file: null,
      error: null,
      message: appending
        ? `appending session ${session.session}: ${startAt} → ${target}`
        : existing
          ? "overwriting previous results (old file kept as .bak.json)"
          : "running",
    });
    this.log(
      `[exp] begin ${experimentType} model=${modelType} n=${numImages}` +
        (target < numImages ? ` checkpoint→${target}` : "") +
        (isAccuracy ? ` seed=${seed} res=${resolution}` : ` warmup=${warmup}`) +
        (appending ? ` (append from ${totalDone(results)}, session ${session.session})` : ""),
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
    const done = totalDone(results);

    if (this.state.phase !== "warmup" && done >= run.target) {
      if (run.isAccuracy) return this.finish(this.doneReason());
      run.idleSamples = [];
      this.setState({ phase: "finalIdle" });
      this.send({ t: MsgType.START_FINAL_IDLE });
      this.armTimeout("FINAL_IDLE_END");
      return;
    }

    if (run.isAccuracy) {
      // Position in the permutation = data points so far over all sessions.
      const imageIndex = run.order[done];
      let image;
      try {
        image = await loadImageRGB(imageIndex, run.resolution);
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
    const { results, session } = run;
    const phase = this.state.phase;

    switch (msg.type) {
      case "latencyEnergyResult": {
        // Constant for a given model; kept once per session.
        if (msg.modelPeakMemoryKB != null) session.modelPeakMemoryKB = msg.modelPeakMemoryKB;
        if (msg.modelMemory) session.modelMemory = msg.modelMemory;
        if (msg.idle) {
          // Fake inferences: collected during the idle baselines, discarded otherwise.
          if (phase === "startIdle" || phase === "finalIdle") {
            run.idleSamples.push({ avgPower: msg.avgPower, energyUsed: msg.energyUsed });
            this.armTimeout(phase === "startIdle" ? "START_IDLE_END" : "FINAL_IDLE_END");
          }
          return true;
        }
        if (run.isAccuracy || (phase !== "inferring" && phase !== "warmup")) break;
        this.clearTimeout();
        const sample = {
          modelInference: msg.modelInference,
          avgPower: msg.avgPower,
          energyUsed: msg.energyUsed,
          preprocessingTime: msg.preprocessingTime,
          cameraSnapshotFps: msg.cameraSnapshotFps,
        };
        if (phase === "warmup") {
          session.warmupData.push(sample);
          run.warmupLeft -= 1;
          if (run.warmupLeft <= 0) this.setState({ phase: "inferring" });
        } else {
          session.data.push(sample);
          this.setState({ done: totalDone(results) });
        }
        this.save();
        this.next();
        return true;
      }

      case "inferenceResult": {
        if (!run.isAccuracy || phase !== "inferring" || run.pendingIndex == null) break;
        this.clearTimeout();
        const imageIndex = run.pendingIndex;
        const gt = run.labels[imageIndex];
        let sample = { imageIndex, mnae: null };
        if (msg.keypoints?.length === gt.length) {
          sample = {
            imageIndex,
            mnae: computeMnae(msg.keypoints, gt),
            ...computePck(msg.keypoints, gt),
            // Predicted keypoints (input-resolution pixels, 0.01 px), so any
            // other metric can be computed later without re-running.
            pred: msg.keypoints.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]),
          };
        } else {
          this.log(`[exp] image ${imageIndex}: expected ${gt.length} keypoints, got ${msg.keypoints?.length ?? 0}`);
        }
        session.data.push(sample);
        this.onImage({
          imageIndex,
          dim: run.pendingImage.dim,
          bytes: run.pendingImage.bytes,
          keypoints: msg.keypoints,
          groundTruth: gt,
        });
        run.pendingIndex = null;
        run.pendingImage = null;
        this.setState({ done: totalDone(results) });
        this.save();
        this.next();
        return true;
      }

      case "startIdleEnd": {
        if (run.isAccuracy || phase !== "startIdle") break;
        this.clearTimeout();
        // Each session keeps its own baselines, so an append never overwrites
        // an earlier session's.
        const baseline = this.takeIdleBaseline(msg, "starting");
        Object.assign(session, {
          startingIdlePower: baseline.avgPower,
          startingIdlePowerStd: baseline.avgPowerStd,
          startingAvgEnergy: baseline.avgEnergy,
          startingAvgEnergyStd: baseline.avgEnergyStd,
          startingIdleSamples: baseline.samples,
          startingIdleData: baseline.data,
        });
        this.setState({ phase: run.warmupLeft > 0 ? "warmup" : "inferring" });
        this.save();
        this.next();
        return true;
      }

      case "finalIdleEnd": {
        if (run.isAccuracy || phase !== "finalIdle") break;
        this.clearTimeout();
        const baseline = this.takeIdleBaseline(msg, "ending");
        Object.assign(session, {
          endingIdlePower: baseline.avgPower,
          endingIdlePowerStd: baseline.avgPowerStd,
          endingAvgEnergy: baseline.avgEnergy,
          endingAvgEnergyStd: baseline.avgEnergyStd,
          endingIdleSamples: baseline.samples,
          endingIdleData: baseline.data,
        });
        this.finish(this.doneReason());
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
      return {
        avgPower: endMsg.avgPower ?? null,
        avgPowerStd: null,
        avgEnergy: endMsg.energy ?? null,
        avgEnergyStd: null,
        samples: 0,
        data: [],
      };
    }
    const power = stats(samples.map((s) => s.avgPower));
    const energy = stats(samples.map((s) => s.energyUsed));
    const out = {
      avgPower: power.mean,
      avgPowerStd: power.std,
      avgEnergy: energy.mean,
      avgEnergyStd: energy.std,
      samples: samples.length,
      data: samples,
    };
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

  // "complete" once numImages is reached, else this session hit its checkpoint.
  doneReason() {
    const { results, target } = this.run;
    return target >= results.numImages
      ? "complete"
      : "checkpoint reached; append to continue";
  }

  finish(reason) {
    this.stop(reason);
  }

  stop(reason, { error = false, notifyEsp = true } = {}) {
    if (!this.state.running) return;
    this.clearTimeout();
    this.runId += 1; // invalidate anything still in flight
    if (notifyEsp) this.send({ t: MsgType.END_EXPERIMENT });
    const run = this.run;
    const done = run ? totalDone(run.results) : 0;
    // Summary stats are only computed here, once the experiment has ended
    // (completed, stopped early or disconnected): this session's, then the
    // overall one over every session in the file.
    if (run) {
      run.session.endedAt = new Date().toISOString();
      run.session.endReason = reason;
      // Every session's summary is recomputed from its data, so older sessions
      // (migrated ones, or ones summarized by an older formula) stay consistent.
      for (const s of run.results.sessions) {
        s.summary = summarizeSession(run.results.experimentType, s);
      }
      run.results.summary = summarizeOverall(run.results);
    }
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
