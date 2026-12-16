import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTimersPromises from "node:timers/promises";

const root = NodePath.resolve(import.meta.dirname, "../..");
const cli = NodePath.join(root, "apps/server/dist/bin.mjs");
const host = "127.0.0.1";
const check = process.argv[2] === "--check";
const local = process.argv[2] === "--local";
const profile = NodePath.resolve(root, "../.hermes-magi");

async function selectPort(port) {
  const socket = NodeNet.createServer();
  socket.listen(port, host);
  try {
    await NodeEvents.once(socket, "listening");
    return socket.address().port;
  } catch (error) {
    if (error.code === "EADDRINUSE")
      throw new Error(`${port} 番ポートは使用中です。起動済みの画面を確認してください。`, {
        cause: error,
      });
    throw error;
  } finally {
    socket.close();
  }
}

async function verifyClient(origin, server) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null || server.signalCode)
      throw new Error("MAGI の起動に失敗しました。");
    const manifest = await fetch(origin + "/manifest.webmanifest", {
      signal: AbortSignal.timeout(1200),
    }).catch(() => null);
    if (!manifest || manifest.status === 503) {
      await manifest?.body?.cancel();
      await NodeTimersPromises.setTimeout(300);
      continue;
    }
    const worker = await fetch(origin + "/sw.js");
    const push = await fetch(origin + "/api/magi/push/status");
    if (!manifest.ok) throw new Error(`manifest の取得に失敗しました (HTTP ${manifest.status})`);
    const name = (await manifest.json()).name;
    const hasWorker = (await worker.text()).includes("notificationclick");
    if (name !== "シン・MAGI v2" || !hasWorker || ![401, 403].includes(push.status)) {
      throw new Error(
        `ビルドを確認してください。manifest=${name}, worker=${hasWorker}, push=${push.status}`,
      );
    }
    return;
  }
  throw new Error("MAGI の起動がタイムアウトしました。");
}

async function main() {
  if (process.argv.length !== (check || local ? 3 : 2))
    throw new Error("使い方: node magi/iphone/start.mjs [--check|--local]");
  if (!NodeFS.existsSync(cli) || !NodeFS.existsSync(NodePath.join(root, "apps/web/dist/sw.js")))
    throw new Error("先に MAGI の server と web をビルドしてください。");
  let separate = false;
  if (!check) {
    const tasks = NodeChildProcess.execFileSync(
      "tasklist.exe",
      ["/FI", "IMAGENAME eq MAGI.exe", "/NH"],
      {
        encoding: "utf8",
      },
    );
    const running = /MAGI[.]exe/i.test(tasks);
    separate = running || !NodeFS.existsSync(NodePath.join(profile, "userdata/settings.json"));
    if (running && !local)
      throw new Error("ジョブの終了を待ち、PC 版 MAGI を完全に終了してから起動してください。");
    if (separate && !local) throw new Error("settings.json がありません。PC 版 MAGI を一度起動して初期設定を完了してください。");
    if (!local) NodeChildProcess.execFileSync("tailscale.exe", ["status"], {
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  const port = await selectPort(check ? 0 : separate ? 3775 : 3774);
  const base = check ? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "magi-iphone-"))
    : separate ? NodePath.resolve(root, "../.shin-magi-v2-test") : profile;
  if (local) console.log(separate
    ? "通常版とは別のテスト環境で起動します。設定と会話履歴は共有しません。"
    : "通常版と同じ設定・会話履歴で起動します。");
  const env = {
    ...process.env,
    T3CODE_HOME: base,
    MAGI_HERMES_BASE_DIR: base,
    MAGI_HERMES_PORT: String(port),
  };
  delete env.VITE_HTTP_URL;
  delete env.VITE_WS_URL;
  delete env.T3CODE_WORKFLOWS;
  if (!check) env.T3CODE_WORKFLOWS = NodePath.join(root, "magi/hermes/research-workflow.ts");
  const server = NodeChildProcess.spawn(
    process.execPath,
    [cli, "serve", "--host", host, "--port", String(port), "--base-dir", base,
      "--no-browser"],
    {
      cwd: check ? base : root,
      env,
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const closed = NodeEvents.once(server, "close");
  const stop = () => {
    if (server.exitCode === null && !server.signalCode) server.kill();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let input;
  try {
    await verifyClient("http://" + host + ":" + port, server);
    if (local) {
      const origin = `http://${host}:${port}`;
      console.log(`シン・MAGI v2  ${origin}  この画面を開いたまま使います。Ctrl+C で停止します。`);
      function openLocal(manual) {
        try {
          const output = NodeChildProcess.execFileSync(process.execPath,
            [cli, "pair", "--base-dir", base], { cwd: root, env, encoding: "utf8" });
          const target = output.match(/^Pairing URL: (\S+)/m)?.[1];
          if (!target || !target.startsWith(origin + "/pair")) throw new Error();
          if (!manual) {
            try {
              NodeChildProcess.execFileSync("rundll32.exe", ["url.dll,FileProtocolHandler", target],
                { windowsHide: true, stdio: "ignore", timeout: 10000 });
              return;
            } catch { /* Allow manual login when Windows has no default browser. */ }
          }
          console.log("次の一時URLをブラウザーで開いてください。共有しないでください。");
          console.log(target);
        } catch {
          console.error("ログイン用URLを発行できませんでした。Enter で再試行してください。");
        }
      }
      console.log("ブラウザーが開かない場合は Enter で手動ログイン用の一時URLを表示します。");
      openLocal(false);
      input = NodeReadline.createInterface({ input: process.stdin, output: process.stdout });
      input.on("line", () => openLocal(true));
      input.on("SIGINT", stop);
      const [code] = await closed;
      if (code) process.exitCode = code;
      return;
    }
    if (check) {
      // Exercise only the disposable server. Do not expose its pairing link or create a Serve route.
      const origin = "http://" + host + ":" + port;
      const output = NodeChildProcess.execFileSync(
        process.execPath,
        [cli, "pair", "--base-dir", base],
        {
          env,
          cwd: base,
          encoding: "utf8",
        },
      );
      const credential = output.match(/^Token: (\S+)/m)?.[1];
      if (!credential || !output.includes("Pairing URL: " + origin + "/pair")) {
        throw new Error("一時環境のペアリング先を確認できません。");
      }
      const session = await fetch(origin + "/api/auth/browser-session", {
        method: "POST",
        headers: { "Content-Type": "application/json", origin },
        body: JSON.stringify({ credential }),
      });
      const cookie = session.headers.get("set-cookie")?.split(";")[0];
      if (!session.ok || !cookie) throw new Error("ペアリング失敗 " + session.status);
      const status = await fetch(origin + "/api/magi/push/status", { headers: { cookie } });
      const info = await status.json();
      if (!status.ok || !info.publicKey || info.subscriptionCount !== 0)
        throw new Error("通知APIの認証失敗 " + status.status);
      console.log(
        "OK: MAGI manifest, push worker, pairing, session cookie and push public key (isolated profile)",
      );
      return;
    }
    function pair() {
      console.log("この QR は PC を操作できる一時キーです。共有しないでください。");
      try {
        NodeChildProcess.execFileSync(
          process.execPath,
          [
            cli,
            "pair",
            "--base-dir",
            base,
            "--tailscale",
            "--tailscale-serve-port",
            "8443",
            "--label",
            "iPhone",
          ],
          { cwd: root, env, stdio: "inherit" },
        );
      } catch {
        console.error(
          "QR の発行に失敗しました。Tailscale のログイン、HTTPS と Serve の設定を確認してください。",
        );
      }
      console.log("この画面を開いたまま使います。Enter で QR を再発行、Ctrl+C で停止します。");
    }
    pair();
    input = NodeReadline.createInterface({ input: process.stdin, output: process.stdout });
    input.on("line", pair);
    input.on("SIGINT", stop);
    const [code] = await closed;
    if (code) process.exitCode = code;
  } finally {
    input?.close();
    stop();
    await closed;
    if (check) NodeFS.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
