import { describe, expect, it } from "vitest";
import { isKnownPushEndpoint } from "@/lib/utils/push-endpoint";

describe("isKnownPushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc:APA91b",
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGuQ",
    "https://wns2-by3p.notify.windows.com/w/?token=BQYAAA%3d",
  ])("accepts %s", (endpoint) => {
    expect(isKnownPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "not a url",
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://localhost/push",
    "https://169.254.169.254/latest/meta-data",
    "https://fcm.googleapis.com.evil.test/x",
    "https://evilnotify.windows.com/x",
    "https://storage.googleapis.com/bucket",
    "https://fcm.googleapis.com:8443/x",
    "https://user@fcm.googleapis.com/x",
    "https://fcm.googleapis.com@evil.test/x",
    "https://evil.test#.push.apple.com/x",
    "https://evil.test\\.push.apple.com/x",
    "https:\\\\fcm.googleapis.com/x",
    `https://${"a".repeat(250)}.push.apple.com/x`,
  ])("refuses %s", (endpoint) => {
    expect(isKnownPushEndpoint(endpoint)).toBe(false);
  });
});
