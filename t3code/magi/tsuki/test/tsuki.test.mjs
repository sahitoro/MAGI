import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderTsukiEnv, buildFxBackendSnippet } from "../src/config.mjs";
import { fetchTsukiStatus, syncTsukiSkills } from "../src/client.mjs";

test("loopback only, opt-in dream", () => {
  assert.match(renderTsukiEnv(), /^TSUKI_PROXY_LISTEN=127\.0\.0\.1:8000\nTSUKI_SERVER=http:\/\/127\.0\.0\.1:8001\nTSUKI_DREAM_AT=off\n/);
  assert.match(renderTsukiEnv({ dreamEnabled: true }), /TSUKI_DREAM_AT=00:00/);
  assert.throws(() => renderTsukiEnv({ listen: "0.0.0.0:8000" }));
  assert.throws(() => renderTsukiEnv({ serverUrl: "http://127.0.0.1:8001\nX=1" }));
  assert.equal(buildFxBackendSnippet().baseUrl, "http://127.0.0.1:8000/v1");
});

test("online, partial failure, timeout and offline", async t => {
  let mode = "online";
  const server = createServer((req, res) => {
    if (mode === "timeout") return;
    if (req.url === "/tsuki/stats") return res.end('{"dreams":3}');
    if (req.url === "/v1/models" && mode === "online") return res.end('{"data":[{"id":"local"}]}');
    res.writeHead(503).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  assert.deepEqual(await fetchTsukiStatus(url), {
    status: "online", proxyUrl: url, models: ["local"], stats: { dreams: 3 }, errors: [],
  });
  mode = "partial";
  assert.equal((await fetchTsukiStatus(url)).status, "degraded");
  mode = "timeout";
  assert.equal((await fetchTsukiStatus(url, { timeoutMs: 50 })).status, "offline");
  server.close();
  server.closeAllConnections();
  assert.equal((await fetchTsukiStatus(url)).status, "offline");
});

test("skills show to frontmatter, reject empty and linked destination", async t => {
  const targetDir = await mkdtemp(join(tmpdir(), "tsuki-"));
  t.after(() => rm(targetDir, { recursive: true, force: true }));
  const skillsText = "=== tsuki skills (1 canonical skills in skills) ===\r\n  review    | code   | ok:2 rec:1 fail:0 | tools=[read]\r\n\nQuick Dream sheet: secret";
  const file = await syncTsukiSkills({ targetDir, skillsText });
  const result = await readFile(file, "utf8");
  assert.match(result, /^---\nname: tsuki-learned\ndescription: .+\n---\n/);
  assert.match(result, /review/);
  assert.doesNotMatch(result, /secret/);
  await assert.rejects(syncTsukiSkills({ targetDir, skillsText: "" }));
  await rm(join(targetDir, "tsuki-learned"), { recursive: true });
  await symlink(targetDir, join(targetDir, "tsuki-learned"), "junction");
  await assert.rejects(syncTsukiSkills({ targetDir, skillsText }));
});
