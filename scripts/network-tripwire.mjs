/**
 * Runtime Network Tripwire (MAGIv3 / Maestro)
 *
 * Loaded via `node --import ./scripts/network-tripwire.mjs` during smoke tests.
 * Intercepts outbound TCP sockets and fetch() calls and blocks + logs any
 * non-loopback destination so we can prove zero external connections occur.
 */
import net from "node:net";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1", ""]);

function isLoopbackHost(host) {
  if (host === undefined || host === null) return true;
  const normalized = String(host).trim().toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized);
}

const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedConnect(...args) {
  const first = args[0];
  let host;
  let port;
  if (typeof first === "object" && first !== null) {
    // Named pipes / unix sockets (`path`) are local IPC
    if (first.path) return origConnect.apply(this, args);
    host = first.host;
    port = first.port;
  } else if (typeof first === "number") {
    port = first;
    host = typeof args[1] === "string" ? args[1] : "127.0.0.1";
  } else if (typeof first === "string") {
    // Pipe path
    return origConnect.apply(this, args);
  }
  if (!isLoopbackHost(host)) {
    const msg = `[NETWORK_TRIPWIRE] Blocked non-loopback TCP connect to ${host}:${port}`;
    console.error(msg);
    throw new Error(msg);
  }
  return origConnect.apply(this, args);
};

const origFetch = globalThis.fetch;
if (typeof origFetch === "function") {
  globalThis.fetch = function patchedFetch(input, init) {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    if (urlStr) {
      try {
        const u = new URL(urlStr);
        if (!isLoopbackHost(u.hostname)) {
          const msg = `[NETWORK_TRIPWIRE] Blocked non-loopback fetch to ${u.href}`;
          console.error(msg);
          return Promise.reject(new Error(msg));
        }
      } catch {
        // Relative or non-URL input
      }
    }
    return origFetch.call(this, input, init);
  };
}
