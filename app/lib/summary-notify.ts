"use client";
import { toast } from "sonner";
import { noticesChanged } from "./meeting-issues-client";

const ASKED_KEY = "summary-notify-asked";
const meetingPath = (id: string) => `/meeting/${encodeURIComponent(id)}`;

/** Ask once per device, from the click that starts a summary. Declining keeps the in-app notice. */
export function askSummaryNotifications() {
  try {
    if (!("Notification" in window) || Notification.permission !== "default" || localStorage.getItem(ASKED_KEY)) return;
    localStorage.setItem(ASKED_KEY, "1");
    void Promise.resolve(Notification.requestPermission()).catch(() => {});
  } catch { /* Notifications are optional. */ }
}

/** Tell the user a report is ready: in the app, and from the browser when they are elsewhere. */
export function notifySummaryDone(meeting: { id: string; title?: string }) {
  const path = meetingPath(meeting.id);
  const title = meeting.title?.trim() || "Cuộc họp chưa đặt tên";
  const viewing = () => window.location.pathname === path;
  // A new tab keeps a recording in this one running.
  const open = () => { window.focus(); if (!viewing()) window.open(path, "_blank", "noopener"); };

  window.dispatchEvent(new Event(noticesChanged));
  toast.success(`Đã tóm tắt xong: ${title}`, {
    id: `summary-${meeting.id}`,
    ...(viewing() ? {} : { duration: 15_000, action: { label: "Mở cuộc họp", onClick: open } }),
  });

  if (!document.hidden && document.hasFocus()) return;
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const notification = new Notification("Đã tóm tắt xong", { body: title, tag: `summary-${meeting.id}`, icon: "/favicon.ico" });
    notification.onclick = () => { notification.close(); open(); };
  } catch { /* Some mobile browsers do not allow this; the in-app notice remains. */ }
}
