import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { connection } from "next/server";

const run = promisify(execFile);

// GET /api/esp-url  ->  { ssid, network, url }
//
// The browser can't see which Wi-Fi network the laptop is on, but this
// server runs on the laptop and can. It reads the current SSID and picks the
// ESP's address from .env.local:
//
//   laptop on WIFI_SSID_1 (e.g. "dubai")            -> DUBAI_IP
//   laptop on WIFI_SSID_2 (e.g. "RobotNet-Legacy")  -> ROBONET_IP
//   anything else (the ESP's own SoftAP, unknown)   -> SOFTAP_IP
//
// An *_IP value can be a bare IP ("192.168.1.50") or a full ws:// URL.
// WIFI_SSID_1 / WIFI_SSID_2 are the same variables the ESP build reads, so the
// network names only live in one place.

const WS_PORT = 80;
const WS_PATH = "/ws";
const DEFAULT_SOFTAP_IP = "192.168.4.1";

function toUrl(value) {
  if (!value) return null;
  return /^wss?:\/\//.test(value) ? value : `ws://${value}:${WS_PORT}${WS_PATH}`;
}

// Current Wi-Fi SSID, or null (wired, Wi-Fi off, or an OS we don't handle).
async function currentSsid() {
  try {
    if (process.platform === "win32") {
      const { stdout } = await run("netsh", ["wlan", "show", "interfaces"], { windowsHide: true });
      // "    SSID                   : dubai"  (the BSSID line is a different key)
      const m = stdout.match(/^\s*SSID\s*:\s*(.+?)\s*$/m);
      return m ? m[1] : null;
    }
    if (process.platform === "darwin") {
      const { stdout } = await run("networksetup", ["-getairportnetwork", "en0"]);
      const m = stdout.match(/Current Wi-Fi Network:\s*(.+?)\s*$/m);
      return m ? m[1] : null;
    }
    const { stdout } = await run("iwgetid", ["-r"]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function GET() {
  // Never prerender or cache this: the network can change between requests.
  // (With cacheComponents on, this replaces `export const dynamic`.)
  await connection();
  const ssid = await currentSsid();
  const env = process.env;

  let network = "softap";
  let url = toUrl(env.SOFTAP_IP) ?? toUrl(DEFAULT_SOFTAP_IP);
  if (ssid && env.WIFI_SSID_1 && ssid === env.WIFI_SSID_1 && env.DUBAI_IP) {
    network = "dubai";
    url = toUrl(env.DUBAI_IP);
  } else if (ssid && env.WIFI_SSID_2 && ssid === env.WIFI_SSID_2 && env.ROBONET_IP) {
    network = "robonet";
    url = toUrl(env.ROBONET_IP);
  }
  return Response.json({ ssid, network, url });
}
