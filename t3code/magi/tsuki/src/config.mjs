export const defaults = Object.freeze({
  proxyUrl: "http://127.0.0.1:8000",
  serverUrl: "http://127.0.0.1:8001",
  dreamEnabled: false,
});

export function localUrl(value = defaults.proxyUrl) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value) || /[\r\n]/.test(value)) {
    throw new Error("URL は http://127.0.0.1:ポート番号 に限定されています");
  }
  return new URL(value).origin;
}

export function renderTsukiEnv({ listen, proxyUrl, serverUrl = defaults.serverUrl, dreamEnabled = false } = {}) {
  const proxy = localUrl(listen === undefined ? proxyUrl : "http://" + listen);
  const server = localUrl(serverUrl);
  if (proxy === server) throw new Error("プロキシとサーバーは別ポートにしてください");
  return [
    "TSUKI_PROXY_LISTEN=" + new URL(proxy).host,
    "TSUKI_SERVER=" + server,
    "TSUKI_DREAM_AT=" + (dreamEnabled === true ? "00:00" : "off"),
    "TSUKI_IDLE_MINS=20",
    "",
  ].join("\n");
}

export function buildFxBackendSnippet({ proxyUrl, model = "smalltide" } = {}) {
  if (!model.trim() || /[\x00-\x1f]/.test(model)) throw new Error("モデル ID が不正です");
  return { name: "tsuki", baseUrl: localUrl(proxyUrl) + "/v1", model };
}
