import {describe,expect,it,vi,beforeEach} from 'vitest';
import {isSummaryRunning, summaryProgressView, SUMMARY_ABANDONED_MS, type SummaryProgress} from '@/app/lib/summary-progress';
import {memoryFirestore} from '@/tests/helpers/admin-firestore';
const state=vi.hoisted(()=>({store:new Map<string,any>(),db:null as any}));
vi.mock('@/app/lib/firebase-admin',()=>({getAdminDb:()=>state.db}));
import {parseSummarySave,saveSummaryResult,updateSummaryStage} from '@/app/lib/summary-progress-server';
const progress:SummaryProgress={operationId:'current',stage:'preparing',startedAt:1000,updatedAt:1000};
beforeEach(()=>{state.store.clear();state.db=memoryFirestore(state.store);});
describe('summary process progress',()=>{
 it('counts completed process steps, without inventing provider generation percentages',()=>{
  expect(summaryProgressView(progress,'summarizing',2000)).toMatchObject({percent:0,completedSteps:0});
  expect(summaryProgressView({...progress,stage:'generating'},'summarizing',2000)).toMatchObject({percent:33,completedSteps:1,label:'Đang chờ AI tạo biên bản'});
  expect(summaryProgressView({...progress,stage:'saving'},'summarizing',2000)).toMatchObject({percent:66,completedSteps:2});
  expect(summaryProgressView({...progress,stage:'completed'},'completed',900000)).toMatchObject({percent:100,completedSteps:3,needsAttention:false});
 });
 it('shows interrupted work instead of leaving a fake active percentage indefinitely',()=>{
  expect(summaryProgressView(progress,'summarizing',500000)).toMatchObject({needsAttention:true,indeterminate:true});
  expect(summaryProgressView(undefined,'completed')).toBeNull();
  expect(summaryProgressView(undefined,'summarizing')).toMatchObject({indeterminate:true});
 });
 it('updates only the current operation belonging to the authenticated owner',async()=>{
  state.store.set('meetings/m',{userId:'alice',summaryProgress:progress,summary:'Keep report'});
  await updateSummaryStage('m','bob','current','failed');
  await updateSummaryStage('m','alice','old','failed');
  expect(state.store.get('meetings/m').summaryProgress.stage).toBe('preparing');
  await updateSummaryStage('m','alice','current','generating');
  expect(state.store.get('meetings/m')).toMatchObject({summary:'Keep report',summaryProgress:{stage:'generating',startedAt:1000,operationId:'current'}});
 });
 it('never lets a late stage update undo a cancel, and reports that the run is over',async()=>{
  state.store.set('meetings/m',{userId:'alice',status:'completed',summaryProgress:{...progress,stage:'cancelled'}});
  expect(await updateSummaryStage('m','alice','current','saving')).toBe(false);
  expect(state.store.get('meetings/m').summaryProgress.stage).toBe('cancelled');
  state.store.set('meetings/m',{userId:'alice',summaryProgress:progress});
  expect(await updateSummaryStage('m','alice','current','generating')).toBe(true);
 });
 it('saves a finished report only for the current, uncancelled run of its owner',async()=>{
  const meeting={userId:'alice',status:'summarizing',summary:'Old',summaryNeedsReview:true,summaryProgress:progress};
  for(const [uid,operation,stage] of [['bob','current','saving'],['alice','old','saving'],['alice','current','cancelled']] as const){
   state.store.set('meetings/m',{...meeting,summaryProgress:{...progress,stage}});
   expect(await saveSummaryResult('m',uid,operation,'New',{})).toBe(false);
   expect(state.store.get('meetings/m').summary).toBe('Old');
  }
  state.store.set('meetings/m',meeting);
  const wordSource={path:'users/alice/uploads/word/a.docx',name:'A.docx'};
  expect(await saveSummaryResult('m','alice','current','New',{wordSource})).toBe(true);
  expect(state.store.get('meetings/m')).toMatchObject({summary:'New',status:'completed',summaryNeedsReview:false,
   summaryWordTemplate:wordSource,summaryProgress:{operationId:'current',stage:'completed',startedAt:1000}});
 });
 it('attaches only the owner\'s own Word template and otherwise leaves saving to the browser',()=>{
  const wordSource={path:'users/alice/uploads/word/a.docx',name:'A.docx',formIndex:3};
  expect(parseSummarySave({wordSource,other:1},'alice')).toEqual({recordingSaved:false,wordSource});
  expect(parseSummarySave({wordSource},'bob')).toBeUndefined();
  expect(parseSummarySave(undefined,'alice')).toBeUndefined();
  expect(parseSummarySave({recordingSaved:true},'alice')).toEqual({recordingSaved:true});
 });
 it('unlocks the meeting when a run fails after its tab was closed',async()=>{
  state.store.set('meetings/m',{userId:'alice',status:'summarizing',summary:'Old',summaryProgress:progress});
  await updateSummaryStage('m','alice','current','failed');
  expect(state.store.get('meetings/m')).toMatchObject({status:'completed',summary:'Old'});
 });
 it('treats a run as editable again once it finished, was cancelled or was abandoned',()=>{
  expect(isSummaryRunning({status:'summarizing'})).toBe(true);
  expect(isSummaryRunning({status:'summarizing',summaryProgress:progress},2000)).toBe(true);
  expect(isSummaryRunning({status:'completed',summaryProgress:{...progress,stage:'cancelled'}},2000)).toBe(false);
  expect(isSummaryRunning({status:'summarizing',summaryProgress:progress},1000+SUMMARY_ABANDONED_MS+1)).toBe(false);
  expect(isSummaryRunning({status:'completed'})).toBe(false);
  expect(summaryProgressView({...progress,stage:'cancelled'},'completed',5000)).toMatchObject({label:'Đã huỷ tóm tắt',needsAttention:false});
 });
});
