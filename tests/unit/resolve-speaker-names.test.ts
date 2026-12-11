import { beforeEach, expect, it, vi } from "vitest";
import { mockMeeting, mockSegment, mockSpeaker } from "@/tests/helpers/fixtures";
const mocks = vi.hoisted(() => ({ get: vi.fn(), current: vi.fn(), update: vi.fn() }));
vi.mock("@/app/lib/firebase-admin", () => ({getAdminDb:()=>({
  collection:()=>({doc:()=>({get:mocks.get})}),
  runTransaction: (work: (tx: { get: typeof mocks.current; update: typeof mocks.update }) => unknown) =>
    work({get:mocks.current,update:mocks.update}),
})}));
vi.mock("@/app/lib/meeting-content", () => ({loadMeetingContent:async (meeting:unknown)=>meeting}));
import { resolveSpeakerNames } from "@/app/lib/resolve-speaker-names";
const original=mockMeeting({userId:"owner",summary:"Old report",speakers:[mockSpeaker({id:"a",name:"Người nói 1"}),mockSpeaker({id:"b",name:"Người nói 2"})],segments:[mockSegment({id:"call",speakerId:"a",start:0,end:2,text:"Chị Lan, chị báo cáo nhé."}),mockSegment({id:"reply",speakerId:"b",start:2,end:4,text:"Vâng, em báo cáo."})]});
beforeEach(()=>{
  vi.clearAllMocks();
  mocks.get.mockResolvedValue({data:()=>original,updateTime:"revision-1"});
  mocks.current.mockResolvedValue({updateTime:{isEqual:(value: string) => value === "revision-1"}});
});
it("persists inferred names with the source revision before returning renamed summary input",async()=>{
  const generate=vi.fn(async()=>JSON.stringify([{speakerId:"b",name:"Lan",confidence:"medium",evidence:[{kind:"address_response",namingSegmentId:"call",responseSegmentId:"reply",quote:"Chị Lan, chị báo cáo nhé."}]}]));
  const text=await resolveSpeakerNames(original.id,"owner","[00:02] [Người nói 2]: Vâng, em báo cáo.",generate);
  expect(text).toBe("[00:02] [Lan]: Vâng, em báo cáo.");
  expect(mocks.update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({summaryNeedsReview:true,speakers:expect.arrayContaining([expect.objectContaining({id:"b",name:"Lan"})])}));
  expect(mocks.update.mock.calls[0][1]).not.toHaveProperty("segments");
});
it("never sends another owner's transcript to the model",async()=>{
  const generate=vi.fn();
  await resolveSpeakerNames(original.id,"someone-else","source",generate);
  expect(generate).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});
it("skips repeated naming with the same evidence and retries after the transcript changes",async()=>{
  const generate=vi.fn(async()=>"[]");
  expect(await resolveSpeakerNames(original.id,"owner","source",generate)).toBe("source");
  const reviewed={...original,...mocks.update.mock.calls[0][1]};
  expect(mocks.update.mock.calls[0][1]).toEqual({speakerNamingFingerprint:expect.any(String)});
  mocks.get.mockResolvedValue({data:()=>reviewed,updateTime:"revision-1"});
  expect(await resolveSpeakerNames(original.id,"owner","source",generate)).toBe("source");
  expect(generate).toHaveBeenCalledTimes(1);
  const edited={...reviewed,segments:[...original.segments,mockSegment({id:"new",speakerId:"a",text:"Tôi tên là Mai."})]};
  mocks.get.mockResolvedValue({data:()=>edited,updateTime:"revision-1"});
  await resolveSpeakerNames(original.id,"owner","source",generate);
  expect(generate).toHaveBeenCalledTimes(2);
});
it("keeps the original transcript and skips the update if the meeting changed during naming",async()=>{
  mocks.current.mockResolvedValue({updateTime:{isEqual:()=>false}});
  expect(await resolveSpeakerNames(original.id,"owner","source",async()=>"[]")).toBe("source");
  expect(mocks.update).not.toHaveBeenCalled();
});
