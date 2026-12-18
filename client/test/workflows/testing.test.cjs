/* global jest,test,expect,afterEach */
const React = require('react');
const axios = require('axios');
const {render,screen,fireEvent,cleanup} = require('@testing-library/react');
global.ResizeObserver = class {
 observe() {}
 unobserve() {}
 disconnect() {}
};
jest.mock('~/hooks',()=>({useLocalize:()=>key=>key}));
jest.mock('~/utils',()=>({cn:jest.requireActual('../../src/utils/cn').default}));
jest.mock('../../src/components/BusinessSkills/Workflows/Runs',()=>({__esModule:true,default:()=> <p>Fixture audit</p>}));
jest.mock('~/components/Chat/Messages/Content/FileAttachmentCard',()=>({__esModule:true,default:()=>null}));
jest.mock('~/components/Chat/Messages/Content/Parts/LogLink',()=>({useAttachmentLink:()=>({handleDownload:()=>{}})}));
const NodeTest = require('../../src/components/BusinessSkills/Workflows/NodeTest').default;
const original = axios.defaults.adapter;
afterEach(()=>{cleanup();axios.defaults.adapter=original;});
const node={id:'python',name:'Code',type:'python',inputs:{value:{kind:'literal',value:42}},config:{code:'print(42)'}};
test('standalone node testing sends exact revision and resolved inputs to the real data-service endpoint without an agent request',async()=>{
 const calls=[];
 axios.defaults.adapter=async config=>{
  calls.push(config);
  return {status:200,statusText:'OK',headers:{},config,data:{runId:'fixture-run',status:'SUCCEEDED',text:'fixture output',files:[]}};
 };
 render(<NodeTest compact node={node} workflowId="saved-workflow" revision={3} dirty={false}/>);
 fireEvent.click(screen.getByRole('button',{name:'com_ui_workflow_node_test'}));
 await screen.findByText('fixture output');
 expect(calls).toHaveLength(1);
 expect(calls[0].url).toBe('/api/workflows/saved-workflow/node-test');
 expect(JSON.parse(calls[0].data)).toEqual({expectedRevision:3,nodeId:'python',inputs:{value:42}});
 expect(calls[0].signal.aborted).toBe(false);
 cleanup();
 expect(calls[0].signal.aborted).toBe(true);
});
test('unsaved changes cannot execute and input/output nodes do not offer a run control',()=>{
 const view=render(<NodeTest compact node={node} workflowId="saved-workflow" revision={3} dirty/>);
 expect(screen.getByRole('button',{name:'com_ui_workflow_node_test'}).disabled).toBe(true);
 view.rerender(<NodeTest node={{id:'output',name:'Output',type:'output',inputs:{},config:{}}} dirty={false}/>);
 expect(screen.queryByRole('button')).toBeNull();
});
