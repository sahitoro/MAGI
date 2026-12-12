import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "../../threadNotifications";
import {
  disableWebPush,
  enableWebPush,
  getCurrentPushSubscription,
  isWebPushSupported,
  sendTestWebPush,
} from "../../lib/webPush";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <SettingsRow
      {...searchableSetting("thread-notifications")}
      description={
        permissionMessage ??
        gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while T3 Code is open.`
      }
      control={
        <Select
          value={mode}
          disabled={requesting}
          onValueChange={async (value) => {
            if (
              value !== "off" &&
              value !== "notifications" &&
              value !== "sound" &&
              value !== "notifications-and-sound"
            )
              return;
            setPermissionMessage(null);
            if (hasNotificationSound(value)) unlockNotificationAudio();
            if (hasDesktopNotifications(value)) {
              if (typeof Notification === "undefined" || !window.isSecureContext) {
                setPermissionMessage(
                  gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`,
                );
                return;
              }
              setRequesting(true);
              const permission = await settlePromise(() => Notification.requestPermission());
              setRequesting(false);
              if (permission._tag === "Failure") {
                setPermissionMessage(
                  gt`Notifications are unavailable in this browser. Sound only is still available.`,
                );
                return;
              }
              if (permission.value !== "granted") {
                setPermissionMessage(
                  gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
                );
                return;
              }
            }
            updateSettings({ notificationMode: value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Thread notifications`}>
            <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
              <SelectItem key={value} hideIndicator value={value}>
                {m(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function PushNotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const { description, control } = usePushControls();
  return (
    <SettingsRow
      {...searchableSetting("push-notifications")}
      description={description}
      control={control}
    />
  );
}

export function usePushControls() {
  const gt = useGT();
  const supported = isWebPushSupported();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the browser's push subscription, an external system.
  useEffect(() => {
    if (!supported) return;
    void getCurrentPushSubscription().then(
      (subscription) => setEnabled(subscription !== null),
      () => setEnabled(false),
    );
  }, [supported]);

  const run = async (action: () => Promise<void>, done: string, next: boolean | null) => {
    setBusy(true);
    setMessage(null);
    const result = await settlePromise(action);
    setBusy(false);
    if (result._tag === "Failure") {
      setMessage(
        gt`Push notification request failed. Check notification permission and try again.`,
      );
      return;
    }
    if (next !== null) setEnabled(next);
    setMessage(done);
  };

  return {
    description:
      message ??
      (supported
        ? gt`Get alerts for approvals, questions, completed jobs and failures. Notifications include job titles. A test reaches all subscribed devices.`
        : gt`Open the HTTPS link in Safari, add MAGI to your Home Screen, then launch it from there to enable notifications.`),
    control: (
      <div className="flex gap-2">
        {enabled ? (
          <>
            <Button
              size="lg"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(
                  sendTestWebPush,
                  gt`Test sent to at least one device. Check this device for the alert.`,
                  null,
                )
              }
            >
              {gt`Send test`}
            </Button>
            <Button
              size="lg"
              variant="outline"
              disabled={busy}
              onClick={() => void run(disableWebPush, gt`Push notifications turned off.`, false)}
            >
              {gt`Turn off`}
            </Button>
          </>
        ) : (
          <Button
            size="lg"
            disabled={!supported || busy || enabled === null}
            onClick={() => void run(enableWebPush, gt`Push notifications turned on.`, true)}
          >
            {gt`Turn on`}
          </Button>
        )}
      </div>
    ),
  };
}
