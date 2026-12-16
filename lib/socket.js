import { encode, decode } from "@msgpack/msgpack";

// ESP32 in SoftAP mode hosts its own network and is reachable at 192.168.4.1
// by default. The ESP side should register a websocket handler at /ws
// (esp_http_server with CONFIG_HTTPD_WS_SUPPORT=y).
// Override with NEXT_PUBLIC_ESP_WS_URL (e.g. in .env.local) to point at a mock.
export const DEFAULT_ESP_URL =
  process.env.NEXT_PUBLIC_ESP_WS_URL || "ws://192.168.4.1/ws";

// ---------------------------------------------------------------------------
// Wire protocol
//
// Every message is one binary websocket frame containing one MessagePack map.
// MessagePack encodes the length of every array / bin / map in its header, so
// no end-of-array markers are needed.
//
//   website -> esp   { t: MsgType.GET_CAMERA_FRAME }
//                    { t: MsgType.GET_MODEL_INFERENCE }
//
//                    -- experiments (see lib/experiment.js for the sequence) --
//                    { t: MsgType.BEGIN_EXPERIMENT,
//                      exp: ExpType.* }        // 0 = accuracy, 1 = latency/energy.
//                                              // latency/energy: ESP starts its
//                                              // starting idle baseline right away
//                    { t: MsgType.INFERENCE_IMAGE,   // accuracy only
//                      dim: 224,
//                      img: <bin> }            // RGB888, dim*dim*3 bytes, row-major
//                    { t: MsgType.SAMPLE_INFERENCE } // latency/energy only: run one
//                                              // camera capture + inference
//                    { t: MsgType.START_FINAL_IDLE }  // latency/energy only
//                    { t: MsgType.END_EXPERIMENT }
//
//   esp -> website   { t: MsgType.CAMERA_FRAME,
//                      dim: <uint>,           // image is dim x dim
//                      img: <bin> }           // image bytes (msgpack bin type).
//                                             // Format inferred from length:
//                                             // dim*dim*3 RGB888, dim*dim*2
//                                             // RGB565 BE, dim*dim gray, else
//                                             // JPEG/PNG. See lib/image.js
//
//                    { t: MsgType.MODEL_INFERENCE,
//                      dim: <uint>,
//                      img: <bin>,
//                      res: [[x, y], ... 21] } // 21 keypoints in image pixel
//                                              // coords (0..dim), nested arrays of
//                                              // float32 (a flat array of 42 is
//                                              // also accepted)
//
//                    { t: MsgType.SERIAL_LOG,
//                      lvl: <level>,           // ESP-IDF log level (1=E 2=W
//                                              // 3=I 4=D 5=V) or "E"/"W"/...
//                      msg: <str> }            // the log line
//
//                    -- experiments --
//                    { t: MsgType.INFERENCE_RESULT,  // accuracy, reply to INFERENCE_IMAGE
//                      res: [[x, y], ... 21] }  // same format as MODEL_INFERENCE res
//                    { t: MsgType.START_IDLE_END }   // latency/energy: starting idle
//                                              // baseline done. Optional pwr/nrg
//                                              // are only used if no idle=true
//                                              // results arrived during it.
//                    { t: MsgType.FINAL_IDLE_END }   // same, for the final baseline
//                    { t: MsgType.LATENCY_ENERGY_RESULT, // reply to SAMPLE_INFERENCE
//                      idle: <bool>,           // true = fake inference during an idle
//                                              // baseline; the website averages these
//                                              // into the baseline (discarded otherwise)
//                      inf_ms: <float>,        // model inference time
//                      pwr: <float>,           // avg power during inference
//                      nrg: <float>,           // energy used during inference
//                      pre_ms: <float>,        // preprocessing time
//                      fps: <float>,           // camera fps at end of inference
//                      mem_kb: <float>,        // model peak RAM (KB), weights excluded
//                      act_kb, pers_kb,        // arena split: activations / persistent (KB)
//                      arena: "sram"|"psram",  // where the tensor arena lives
//                      peak_kb: <float>,       // tensor-level peak: intermediate tensors
//                                              // alive at once at the worst op (KB)
//                      peak_op, peak_op_name,  // that op's index and name
//                      peak_tensors: [[name, bytes, shape], ...] } // biggest first, up to 6
//
// Message types are integers rather than strings: smaller on the wire and a
// plain `switch` on the ESP side. Keep these values in sync with the firmware.
// ---------------------------------------------------------------------------
export const MsgType = Object.freeze({
  // website -> esp
  GET_CAMERA_FRAME: 1,
  GET_MODEL_INFERENCE: 2,
  // esp -> website
  CAMERA_FRAME: 101,
  MODEL_INFERENCE: 102,
  SERIAL_LOG: 103,
  // experiments, website -> esp
  BEGIN_EXPERIMENT: 3,
  INFERENCE_IMAGE: 4,
  SAMPLE_INFERENCE: 5,
  START_FINAL_IDLE: 6,
  END_EXPERIMENT: 7,
  // experiments, esp -> website
  INFERENCE_RESULT: 104,
  START_IDLE_END: 105,
  FINAL_IDLE_END: 106,
  LATENCY_ENERGY_RESULT: 107,
});

// Values for BEGIN_EXPERIMENT's `exp` field.
export const ExpType = Object.freeze({
  ACCURACY: 0,
  LATENCY_ENERGY: 1,
});

// Readable names for logging, e.g. MsgTypeName[101] === "CAMERA_FRAME".
export const MsgTypeName = Object.freeze(
  Object.fromEntries(Object.entries(MsgType).map(([name, code]) => [code, name])),
);

export const NUM_KEYPOINTS = 21;

// Returns res as an array of 21 [x, y] pairs whether it arrived nested or flat.
function toKeypoints(res) {
  if (!Array.isArray(res)) return null;
  if (Array.isArray(res[0])) return res;
  const out = [];
  for (let i = 0; i + 1 < res.length; i += 2) out.push([res[i], res[i + 1]]);
  return out;
}

// Turns a decoded msgpack map into the shape the UI uses.
export function parseMessage(msg) {
  switch (msg?.t) {
    case MsgType.CAMERA_FRAME:
      return { type: "cameraFrame", dim: msg.dim, bytes: msg.img };
    case MsgType.MODEL_INFERENCE:
      return {
        type: "modelInference",
        dim: msg.dim,
        bytes: msg.img,
        keypoints: toKeypoints(msg.res),
      };
    case MsgType.SERIAL_LOG:
      return { type: "serialLog", level: msg.lvl, text: msg.msg, time: Date.now() };
    case MsgType.INFERENCE_RESULT:
      return { type: "inferenceResult", keypoints: toKeypoints(msg.res) };
    case MsgType.START_IDLE_END:
      return { type: "startIdleEnd", avgPower: msg.pwr, energy: msg.nrg };
    case MsgType.FINAL_IDLE_END:
      return { type: "finalIdleEnd", avgPower: msg.pwr, energy: msg.nrg };
    case MsgType.LATENCY_ENERGY_RESULT:
      return {
        type: "latencyEnergyResult",
        idle: !!msg.idle,
        modelInference: msg.inf_ms,
        avgPower: msg.pwr,
        energyUsed: msg.nrg,
        preprocessingTime: msg.pre_ms,
        cameraSnapshotFps: msg.fps,
        // Peak RAM of the model during inference, KB (activations + persistent
        // arena + interpreter objects; weights in flash not counted).
        modelPeakMemoryKB: msg.mem_kb ?? null,
        // Breakdown, constant per model; null with older firmware.
        modelMemory:
          msg.peak_kb == null
            ? null
            : {
                peakRamKB: msg.mem_kb ?? null,
                activationArenaKB: msg.act_kb ?? null,
                persistentArenaKB: msg.pers_kb ?? null,
                arenaLocation: msg.arena ?? null,   // "sram" | "psram"; null with older firmware
                peakTensorKB: msg.peak_kb,
                peakOp: msg.peak_op ?? null,
                peakOpName: msg.peak_op_name ?? null,
                peakTensors: (msg.peak_tensors ?? []).map(([name, bytes, shape]) => ({ name, bytes, shape })),
              },
      };
    default:
      return { type: "unknown", raw: msg };
  }
}

// Thin wrapper around WebSocket: msgpack in/out, auto-reconnect, callbacks.
//
//   onStatus(status)  "connecting" | "connected" | "disconnected"
//   onMessage(msg)    every incoming frame, parsed. type is "cameraFrame",
//                     "modelInference", "serialLog", "inferenceResult",
//                     "startIdleEnd", "finalIdleEnd", "latencyEnergyResult",
//                     "unknown" or "decodeError"
//   onSent(obj)       every outgoing message, after it was sent
//   onLog(line)       connection events and send failures (website side)
//
//   const esp = new EspSocket(url, { onStatus, onMessage, onSent, onLog });
//   esp.connect();
//   esp.requestCameraFrame();
//   esp.close();
export class EspSocket {
  constructor(url = DEFAULT_ESP_URL, { onStatus, onMessage, onSent, onLog } = {}) {
    this.url = url;
    this.onStatus = onStatus ?? (() => {});
    this.onMessage = onMessage ?? (() => {});
    this.onSent = onSent ?? (() => {});
    this.onLog = onLog ?? (() => {});
    this.ws = null;
    this.status = "disconnected";
    this.reconnectDelayMs = 2000;
    this.reconnectTimer = null;
    this.closedByUser = false;
  }

  setStatus(status) {
    this.status = status;
    this.onStatus(status);
  }

  connect() {
    this.closedByUser = false;
    clearTimeout(this.reconnectTimer);
    this.setStatus("connecting");
    this.onLog(`[ws] connecting to ${this.url}`);

    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      this.setStatus("connected");
      this.onLog("[ws] connected");
    };

    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        this.onMessage({ type: "decodeError", error: `unexpected text frame: ${event.data}` });
        return;
      }
      let msg;
      try {
        msg = decode(new Uint8Array(event.data));
      } catch (err) {
        this.onMessage({ type: "decodeError", error: err.message });
        return;
      }
      this.onMessage(parseMessage(msg));
    };

    ws.onclose = () => {
      if (this.ws !== ws) return; // superseded by a newer connection
      this.ws = null;
      this.setStatus("disconnected");
      if (!this.closedByUser) {
        this.onLog(`[ws] disconnected, retrying in ${this.reconnectDelayMs / 1000}s`);
        this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelayMs);
      }
    };

    // onerror is always followed by onclose, which handles the retry.
    ws.onerror = () => {};
  }

  close() {
    this.closedByUser = true;
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.close();
    }
    this.setStatus("disconnected");
  }

  send(obj) {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      this.onLog(`[ws] not connected, ${MsgTypeName[obj.t] ?? obj.t} not sent`);
      return false;
    }
    this.ws.send(encode(obj));
    this.onSent(obj);
    return true;
  }

  requestCameraFrame() {
    return this.send({ t: MsgType.GET_CAMERA_FRAME });
  }

  requestModelInference() {
    return this.send({ t: MsgType.GET_MODEL_INFERENCE });
  }
}
