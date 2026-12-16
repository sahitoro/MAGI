import { assert, it } from "@effect/vitest";
import { isPushEndpoint } from "./WebPushRoutes.ts";

it("validates push provider URLs", () => {
  assert.isTrue(isPushEndpoint("https://fcm.googleapis.com/fcm/send/token"));
  for (const host of [
    "localhost",
    "test.localhost.",
    "127.1",
    "10.1.2.3",
    "[::1]",
    "[::ffff:192.168.1.1]",
    "user@push.example.com",
  ]) {
    assert.isFalse(isPushEndpoint(`https://${host}/push`));
  }
  assert.isFalse(isPushEndpoint("https://push.example.com/" + "x".repeat(4096)));
  assert.isFalse(isPushEndpoint("http://push.example.com"));
});
