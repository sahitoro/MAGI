import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";
import * as NodeVM from "node:vm";

const source = NodeFS.readFileSync(new URL("../../apps/web/public/sw.js", import.meta.url), "utf8");
const origin = "https://pc.example:8443";

function worker(windows = []) {
  const listeners = new Map();
  const actions = [];
  const self = {
    location: { origin },
    addEventListener: (name, listener) => listeners.set(name, listener),
    clients: {
      matchAll: async () => windows,
      openWindow: async (target) => actions.push(["opened", target]),
    },
    registration: {
      showNotification: async (title, options) =>
        actions.push([title, options.data.url, options.body]),
    },
  };
  NodeVM.runInNewContext(source, { self, URL });
  async function dispatch(name, event) {
    let task;
    listeners.get(name)({
      ...event,
      waitUntil: (promise) => {
        task = promise;
      },
    });
    NodeAssert.ok(task);
    await task;
  }
  return {
    actions,
    push: (payload) => dispatch("push", { data: { json: () => payload } }),
    click: (url) =>
      dispatch("notificationclick", {
        notification: { data: { url }, close: () => actions.push("closed") },
      }),
  };
}

NodeTest.test("approval push carries the job link and opens it on a cold start", async () => {
  const app = worker();
  await app.push({ title: "承認が必要です", body: "添付資料を確認", url: "/pc/job" });
  await app.click(app.actions[0][1]);
  NodeAssert.deepEqual(app.actions, [
    ["承認が必要です", "/pc/job", "添付資料を確認"],
    "closed",
    ["opened", origin + "/pc/job"],
  ]);
});

NodeTest.test("an open job is focused without disturbing a different draft", async () => {
  const app = worker([
    { url: origin + "/draft", navigate: async () => NodeAssert.fail() },
    { url: origin + "/pc/job", focus: () => app.actions.push("focused") },
  ]);
  await app.click("/pc/job");
  NodeAssert.deepEqual(app.actions, ["closed", "focused"]);
});

NodeTest.test("navigate to the requested job when MAGI is already open", async () => {
  const app = worker([
    { url: origin + "/", navigate: async (target) => ({ focus: () => app.actions.push(target) }) },
  ]);
  await app.click("/pc/job");
  NodeAssert.deepEqual(app.actions, ["closed", origin + "/pc/job"]);
});

NodeTest.test("external notification targets fall back to the paired PC", async () => {
  for (const path of [
    "https://elsewhere.invalid",
    "//elsewhere.invalid",
    "/\\elsewhere.invalid",
    "/\t/elsewhere.invalid",
    null,
  ]) {
    const app = worker();
    await app.click(path);
    NodeAssert.deepEqual(app.actions, ["closed", ["opened", origin + "/"]]);
  }
});
