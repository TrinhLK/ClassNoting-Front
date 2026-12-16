import type { Meeting, ChatMessage } from "./db";
import { getExtSession, loadExtActivity, loadExtChat } from "./ext-sessions";
import { meetingExtensionSessionId } from "./meeting-extension";
import { participantKey } from "./attendance";
import { unionById } from "./meeting-merge";
import { computeChatStats } from "./chat-stats";

export async function loadMeetingActivity(meeting: Meeting) {
  const stored = {
    participants: meeting.participants,
    chatMessages: meeting.chatMessages,
    attendanceObservations: meeting.attendanceObservations ?? [],
    chatStats: meeting.chatStats,
  };
  const sessionId = meetingExtensionSessionId(meeting);
  if (!sessionId) return stored;
  try {
    const session = await getExtSession(sessionId);
    if (!session || session.ownerUid !== meeting.userId) return stored;
    const history = await loadExtActivity(session);
    const participants = [...new Map(
      [...history.participants, ...(stored.participants ?? [])].map(person => [participantKey(person), person]),
    ).values()];
    const chatMessages = unionById(stored.chatMessages ?? [], history.chatMessages)
      .sort((a, b) => a.timestamp - b.timestamp);
    const attendanceObservations = unionById(stored.attendanceObservations, history.attendanceObservations)
      .sort((a, b) => a.at - b.at);
    return { participants, chatMessages, attendanceObservations, chatStats: computeChatStats(chatMessages, participants) };
  } catch (error) {
    console.warn("[meeting/activity] Cannot load linked extension activity", sessionId, error);
    return stored;
  }
}

export async function loadLinkedMeetingChat(meeting: Meeting, stored: ChatMessage[]) {
  const sessionId = meetingExtensionSessionId(meeting);
  if (!sessionId) return stored;
  try {
    const session = await getExtSession(sessionId);
    if (session?.ownerUid === meeting.userId) {
      return unionById(stored, await loadExtChat(session)).sort((a, b) => a.timestamp - b.timestamp);
    }
  } catch (error) {
    console.warn("[meeting/activity] Cannot load linked extension chat", sessionId, error);
  }
  return stored;
}
