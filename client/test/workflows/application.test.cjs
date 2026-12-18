/* global jest,test,expect,beforeEach,afterEach */
const React=require('react');
const axios=require('axios');
const {render,screen,fireEvent,waitFor,cleanup}=require('@testing-library/react');
const {QueryClient,QueryClientProvider}=require('@tanstack/react-query');
const {createMemoryRouter,RouterProvider,useLocation}=require('react-router-dom');
global.Request=require('cross-fetch').Request;
global.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
const mockCreateAgent=jest.fn(async()=>({id:'agent_fixture',name:'Application'}));
jest.mock('~/hooks',()=>({useLocalize:()=>key=>key}));
jest.mock('~/data-provider', () => ({
  useCreateAgentMutation: () => ({ mutateAsync: mockCreateAgent }),
  useGetFileConfig: () => ({ data: undefined }),
  useUploadAgentPortraitMutation: () =>
    jest.requireActual('@tanstack/react-query').useMutation(
      jest.requireActual('@lorehelm/data-provider').dataService.uploadAgentAvatarAsset,
    ),
}));
jest.mock('~/utils',()=>({cn:jest.requireActual('../../src/utils/cn').default,renderAgentAvatar:()=>null}));
const Create=require('../../src/components/BusinessSkills/Workflows/Create').default;
const Legacy=require('../../src/components/BusinessSkills/Workflows/Legacy').default;
const original=axios.defaults.adapter;
let client;
function Location(){const loc=useLocation();return <output>{loc.pathname+loc.search}</output>;}
function mount(element,url='/rateweave',path='*'){
 client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
 const router=createMemoryRouter([{path,element},{path:'*',element:<Location/>}],{initialEntries:[url]});
 render(<QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider>);
 return router;
}
beforeEach(()=>mockCreateAgent.mockClear());
afterEach(()=>{cleanup();client.clear();axios.defaults.adapter=original;});
test('simple creation collects only metadata, retries the same identity and enters the canvas directly',async()=>{
 const calls=[];
 axios.defaults.adapter=async config=>{
  calls.push(config);
  if(calls.length===1)throw new Error('fixture connection failure');
  return {status:200,statusText:'OK',headers:{},config,data:{workbench:{config:{workflow:{workflowId:'saved-workflow'}}}}};
 };
 const router=mount(<Create onClose={()=>{}}/>,'/rateweave','/rateweave');
 expect(screen.queryByText('com_ui_agent_prompt_goal')).toBeNull();
 expect(screen.getByRole('button',{name:'com_ui_create'}).disabled).toBe(true);
 fireEvent.change(screen.getByRole('textbox',{name:'com_ui_agent_modal_name'}),{target:{value:'Application'}});
 fireEvent.change(screen.getByRole('textbox',{name:'com_ui_description'}),{target:{value:'Metadata only'}});
 fireEvent.click(screen.getByRole('button',{name:'com_ui_create'}));
 await screen.findByRole('alert');
 fireEvent.click(screen.getByRole('button',{name:'com_ui_create'}));
 await waitFor(()=>expect(router.state.location.search).toBe('?workflowId=saved-workflow&assistantId=agent_fixture'));
 expect(mockCreateAgent).toHaveBeenCalledTimes(1);
 expect(mockCreateAgent.mock.calls[0][0]).toEqual({name:'Application',description:'Metadata only',orchestrationMode:'workflow',instructions:'',tools:[],mcpAuthoringMode:'personal'});
 expect(calls.map(call=>call.url)).toEqual(['/api/workflows/agents/agent_fixture/workbench/application','/api/workflows/agents/agent_fixture/workbench/application']);
});
test('old edit links keep their agent identity and open the unified application route',async()=>{
 const router=mount(<Legacy/>,'/assistants/old-agent/edit','/assistants/:agentId/edit');
 await waitFor(()=>expect(router.state.location.pathname+router.state.location.search).toBe('/rateweave?assistantId=old-agent'));
});
