import { execFileSync } from 'node:child_process';
import {
  generateBoundedTitle,
  shouldGenerateConversationTitle,
  TITLE_TIMEOUT_MS,
} from '../../src/utils/title';

const unnamed = { isNewConvo: false, isRootMessage: true, conversation: { title: 'New Chat' } };

describe('provider independent conversation titles', () => {
  test('failed first turn is eligible on root replay and follow-up', () => {
    expect(shouldGenerateConversationTitle(unnamed)).toBe(true);
    expect(shouldGenerateConversationTitle({ ...unnamed, isRootMessage: false })).toBe(true);
    expect(shouldGenerateConversationTitle({ isNewConvo: true, isRootMessage: true })).toBe(true);
  });

  test('named, temporary and unresolved conversations cannot be renamed', () => {
    expect(
      shouldGenerateConversationTitle({ ...unnamed, conversation: { title: '我的月报' } }),
    ).toBe(false);
    expect(shouldGenerateConversationTitle({ ...unnamed, isTemporary: true })).toBe(false);
    expect(shouldGenerateConversationTitle({ ...unnamed, conversation: undefined })).toBe(false);
    expect(shouldGenerateConversationTitle({ ...unnamed, conversation: null })).toBe(false);
  });

  test.each(['deepseek-flash', 'qwen3.7-flash', 'other-model'])(
    '%s uses model title without a provider-specific branch',
    async () => {
      expect(
        await generateBoundedTitle({ text: '查询空气质量', generate: async () => '空气质量查询' }),
      ).toEqual({ title: '空气质量查询', reason: 'MODEL' });
    },
  );

  test('timeout and empty or failed responses use bounded local fallback', async () => {
    jest.useFakeTimers();
    try {
      let aborted = false;
      const pending = generateBoundedTitle({
        text: '长沙八月空气质量月报',
        generate: async (controller) => {
          controller.signal.addEventListener('abort', () => {
            aborted = true;
          });
          return new Promise<string>(() => {});
        },
      });
      await jest.advanceTimersByTimeAsync(TITLE_TIMEOUT_MS);
      expect(await pending).toEqual({ title: '长沙八月空气质量月报', reason: 'TIMEOUT' });
      expect(aborted).toBe(true);
      for (const raw of ['', 'New Chat', '<think>hidden</think>']) {
        expect(
          await generateBoundedTitle({ text: '查询空气质量', generate: async () => raw }),
        ).toEqual({ title: '查询空气质量', reason: 'EMPTY' });
      }
      expect(
        await generateBoundedTitle({
          text: '查询空气质量',
          generate: async () => {
            throw Error('provider');
          },
        }),
      ).toEqual({ title: '查询空气质量', reason: 'FAILED' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('cancelled and explicitly skipped titles remain unpersisted', async () => {
    const controller = new AbortController();
    const pending = generateBoundedTitle({
      text: '查询空气质量',
      signal: controller.signal,
      generate: async () => new Promise<string>(() => {}),
    });
    controller.abort();
    expect(await pending).toEqual({ reason: 'CANCELLED' });
    expect(
      await generateBoundedTitle({ text: '查询空气质量', generate: async () => undefined }),
    ).toEqual({ reason: 'SKIPPED' });
  });

  test('real controller and title service keep Qwen replay stream, FINAL and persistence consistent', () => {
    // Run the actual JS orchestration with only external persistence/model transports substituted.
    const script = String.raw`
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const vm = require('node:vm');
      const path = require('node:path');
      const runtime = require('@lorehelm/api');
      const {tenantStorage} = require('@lorehelm/data-schemas');
      const provider = require('@lorehelm/data-provider');
      const root = path.resolve('../..');
      function load(file, dependencies) {
        const module = {exports:{}};
        vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'), {
          module, exports:module.exports, require:(name) => {
            if (!(name in dependencies)) throw Error('Unexpected dependency '+name);
            return dependencies[name];
          }, AbortController, setTimeout, clearTimeout, process:{env:{}}, crypto:require('node:crypto'),
        }, {filename:file});
        return module.exports;
      }
      async function scenario({manual=false, replaced=false, newChat=false, slow=false, disabled=false}={}) {
        let stored={conversationId:'fixture',title:'New Chat'};
        const wire=[]; const savedMessages=[]; const logs=[];
        const logger={debug:()=>{},warn:()=>{},info:()=>{},error:(...x)=>logs.push(x)};
        let saveCount=0;
        const models={
          getConvo:async()=>({...stored}), getMessages:async()=>[],getFiles:async()=>[],
          saveMessage:async(_,message)=>savedMessages.push(message),
          saveConvo:async(_,update,options)=>{
            assert.equal(options.noUpsert,true);
            assert.ok(options.updateFilter.title.$in.includes('New Chat'));
            if (!options.updateFilter.title.$in.includes(stored.title)) return null;
            stored={...stored,...update}; saveCount++; return {...stored};
          },
        };
        let job={createdAt:1,abortController:new AbortController(),emitter:{on:()=>{}},readyPromise:Promise.resolve()};
        let doneResolve;
        const done=new Promise(resolve=>doneResolve=resolve);
        const jobs={
          createJob:async(streamId,userId,conversationId)=>{
            job={...job,streamId,status:'running',metadata:{tenantId:'fixture-tenant',userId,conversationId}};
            return job;
          }, getJob:async()=>job, updateMetadata:async()=>{},setContentParts:()=>{},
          runWithJob:(_job,operation)=>operation(),
          isCurrentJob:candidate=>candidate.abortController===job.abortController,
          emitChunk:async(_,event)=>wire.push(event), emitDone:async(_,event)=>wire.push(event),
          completeJob:()=>{job.abortController.abort();doneResolve();}, emitError:async()=>assert.fail('unexpected error'),
        };
        const api={...runtime,GenerationJobManager:jobs,
          checkAndIncrementPendingRequest:async()=>({allowed:true}),decrementPendingRequest:async()=>doneResolve(),
          isUnpersistedPreliminaryParent:async()=>false,awaitBusinessSkillPersistence:async promise=>promise,
          sanitizeMessageForTransmit:m=>m,logContextDiagnostics:()=>{},
        };
        const title=load('api/server/services/Endpoints/agents/title.js',{
          '@lorehelm/api':api,'@lorehelm/data-schemas':{logger},'@lorehelm/data-provider':provider,
          '~/cache/getLogStores':()=>({set:async()=>{}}),'~/models':models,
        });
        const controller=load('api/server/controllers/agents/request.js',{
          '@lorehelm/api':api,'@lorehelm/data-schemas':{logger},'@lorehelm/data-provider':provider,
          '~/models':models,'~/cache':{logViolation:()=>{}},'~/server/middleware':{},
          '~/server/cleanup':{disposeClient:()=>{}},
          '~/server/services/MCPRequestContext':{getMCPRequestContext:()=>{},cleanupMCPRequestContextForReq:async()=>{}},
        });
        let generateCount=0;
        const client={options:{agent:{endpoint:'阿里云百炼',model:'qwen3.7-flash'},titleConvo:!disabled},
          contentParts:[],savedMessageIds:new Set(['answer']),
          titleConvo:async()=>{
            generateCount++;
            if(slow) await new Promise(resolve=>setTimeout(resolve,15));
            if(manual) stored.title='用户自定义标题';
            if(replaced) job={...job,createdAt:2,abortController:new AbortController()};
            return '长沙空气质量月报';
          },
          sendMessage:async(text,options)=>{
            const user={messageId:'user',text,conversationId:options.conversationId};
            options.onStart(user,'answer');
            stored.conversationId=options.conversationId;
            return {messageId:'answer',conversationId:options.conversationId,content:[{type:'text',text:'正文保留'}],
              databasePromise:Promise.resolve({conversation:{...stored}})};
          },
        };
        const req={user:{id:'fixture-user',tenantId:'fixture-tenant'},config:{},body:{text:'长沙月报',messageId:'user',
          conversationId:newChat?'new':'fixture',parentMessageId:provider.Constants.NO_PARENT,
          endpointOption:{endpoint:'agents',agent_id:'agent_fixture'}}};
        await tenantStorage.run({tenantId:'fixture-tenant',userId:'fixture-user'},()=>controller(req,{
          json:()=>{},status(code){assert.fail('Unexpected HTTP '+code+': '+logs.map(([text,error])=>text+': '+error?.message).join('; '));},
        },()=>{},async()=>({client}),title));
        await done;
        assert.deepEqual(logs,[]);
        const final=wire.find(e=>e.final);
        if(replaced) { assert.equal(saveCount,0);assert.equal(final,undefined); return; }
        assert.equal(wire.filter(e=>e.final).length,1);
        assert.equal(savedMessages.length,1); // original user, no sibling answer created
        if(manual) {assert.equal(stored.title,'用户自定义标题');assert.equal(saveCount,0);return;}
        if(disabled) {assert.equal(generateCount,0);assert.equal(saveCount,0);return;}
        assert.equal(generateCount,1);assert.equal(saveCount,1);
        assert.equal(final.title,stored.title);assert.equal(final.conversation.title,stored.title);
        assert.equal(final.responseMessage.content[0].text,'正文保留');
        assert.equal(wire.filter(e=>e.event==='title').length,1);
        assert.ok(wire.findIndex(e=>e.event==='title') < wire.findIndex(e=>e.final));
      }
      (async()=>{
        await scenario();await scenario({slow:true});await scenario({newChat:true});
        await scenario({manual:true});await scenario({replaced:true,slow:true});await scenario({disabled:true});
        console.log('VERIFIED');
      })().catch(error=>{console.error(error);process.exitCode=1;});
    `;
    expect(
      execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000 }),
    ).toContain('VERIFIED');
  });
});
