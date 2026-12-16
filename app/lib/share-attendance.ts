import { getAdminDb } from "./firebase-admin";

export function shareAttendanceRef(meetingId: string) {
  return getAdminDb().collection("meetings").doc(meetingId).collection("share_settings").doc("attendance");
}

export async function readShareAttendance(meetingId: string, token: string): Promise<boolean | undefined> {
  const data = (await shareAttendanceRef(meetingId).get()).data();
  return data?.token === token && typeof data.enabled === "boolean" ? data.enabled : undefined;
}
