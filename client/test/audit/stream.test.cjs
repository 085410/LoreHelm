const {reconcileExecutionTrace}=require('../../src/utils/execution');
const trace=(id,revision,events,status='RUNNING')=>({version:1,runId:'run',requestId:'request',messageId:id,parentMessageId:'user',conversationId:'conversation',startedAt:'2026-09-30T08:00:00Z',revision,truncated:false,status,events});
const event=(id,seq,type='SCENE')=>({id,sequence:seq,type,status:'DISCOVERED',timestamp:'2026-09-30T08:00:00Z',title:type,shortSummary:'',entities:[],facts:[],responsibilityHint:'UNKNOWN'});
const message=(id,t)=>({messageId:id,parentMessageId:'user',conversationId:'conversation',sender:'Assistant',text:'已生成的答案',content:[{type:'text',text:'已经流式显示'}],isCreatedByUser:false,metadata:t?{executionTrace:t}:{}});
test('provisional-to-saved identity retains early routes and current content, removing stale audit twin',()=>{
 const old=message('provisional',trace('provisional',7,[event('route',1)]));
 const saved=message('saved');
 const other=message('other', {...trace('other',1,[]),runId:'another-run'});
 const result=reconcileExecutionTrace([old,saved,other],saved,saved,{event:'execution_trace',data:trace('saved',8,[event('tool',2,'TOOL')])},'user');
 expect(result.response.metadata.executionTrace.events.map(e=>e.id)).toEqual(['route','tool']);
 expect(result.response.content).toEqual(saved.content);
 expect(result.messages.map(m=>m.messageId)).toEqual(['saved','other']);
});
test('full final replacement converges with stored history and late stale delta cannot revert it',()=>{
 const final=trace('saved',11,[event('route',1),event('tool',2,'TOOL'),event('final',3,'FINAL')],'COMPLETED');
 const running=message('saved',trace('saved',7,[event('route',1)]));
 const done=reconcileExecutionTrace([running],running,running,{event:'execution_trace',data:final,replace:true},'user').response;
 expect(done.metadata.executionTrace).toEqual(final);
 const stale=reconcileExecutionTrace([done],done,done,{event:'execution_trace',data:trace('saved',8,[event('tool',2,'TOOL')])},'user');
 expect(stale.response.metadata.executionTrace).toEqual(final);
});
