import webPush from "web-push";
import { env } from "@/env";
import { isKnownPushEndpoint } from "@/lib/utils/push-endpoint";

/**
 * Thin wrapper around the `web-push` library for sending web push
 * notifications (Feature 5 — Notifications, PREMIUM tier). Configured
 * lazily so importing this module never throws when VAPID keys are unset —
 * push is simply a no-op and in-app notifications keep working (see
 * `lib/api-services/notifications.ts`, which never blocks on this).
 *
 * Generate a key pair with `npx web-push generate-vapid-keys` and set
 * `VAPID_PRIVATE_KEY` / `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (+ optionally
 * `VAPID_SUBJECT`) to enable push in an environment.
 */

let configured = false;

function ensureConfigured(): boolean {
  if (!env.VAPID_PRIVATE_KEY || !env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) {
    return false;
  }

  if (!configured) {
    webPush.setVapidDetails(
      env.VAPID_SUBJECT ?? "mailto:support@ronin.app",
      env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
      env.VAPID_PRIVATE_KEY,
    );
    configured = true;
  }

  return true;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushTarget {
  endpoint: string;
  keys: PushSubscriptionKeys;
}

export interface PushPayload {
  title: string;
  body: string;
  /** Notification type (e.g. "BUDGET_PERIOD_ENDING") — the service worker's
   * `notificationclick` handler switches on this to resolve a destination
   * URL, mirroring components/notifications/notificationLink.ts. */
  type?: string;
  data?: Record<string, unknown>;
}

export type SendPushResult = "sent" | "skipped" | "stale";

const PUSH_DEADLINE_MS = 5_000;

// web-push's own timeout only fires on a silent socket, so a server that trickles bytes could hold a send open.
const withDeadline = async <T>(send: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Push send timed out")),
      PUSH_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([send, deadline]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Sends a push notification to a single subscription.
 * - `"sent"` — delivered to the push service.
 * - `"skipped"` — VAPID isn't configured, the address isn't on a known push
 *   service (rows saved before that was checked), or the send failed.
 * - `"stale"` — the push service reported the subscription is gone
 *   (404/410); the caller should delete the `PushSubscription` row.
 */
export async function sendPushNotification(
  target: PushTarget,
  payload: PushPayload,
): Promise<SendPushResult> {
  if (!ensureConfigured()) return "skipped";
  if (!isKnownPushEndpoint(target.endpoint)) {
    console.warn("Skipped a push subscription on an unknown push service");
    return "skipped";
  }

  try {
    await withDeadline(
      webPush.sendNotification(
        { endpoint: target.endpoint, keys: target.keys },
        JSON.stringify(payload),
        { timeout: PUSH_DEADLINE_MS },
      ),
    );
    return "sent";
  } catch (error) {
    const statusCode =
      typeof error === "object" && error !== null && "statusCode" in error
        ? (error as { statusCode?: unknown }).statusCode
        : undefined;

    if (statusCode === 404 || statusCode === 410) {
      return "stale";
    }

    console.error("Failed to send push notification", error);
    return "skipped";
  }
}
