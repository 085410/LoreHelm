/* global jest,test,expect,afterEach */
const React = require('react');
const {render,screen,fireEvent,cleanup}=require('@testing-library/react');
let mockSmall=false, mockImmersive=false, mockSidebar=false, mockMounts=0;
jest.mock('@lorehelm/client',()=>({useMediaQuery:()=>mockSmall}));
jest.mock('recoil',()=>({useRecoilValue:(key)=>key === 'expanded' && mockSidebar}));
jest.mock('~/store',()=>({__esModule:true,default:{sidebarExpanded:'expanded',sidebarCollapsed:'collapsed'}}));
jest.mock('~/components/ui/Layout',()=>({useWorkspaceLayout:()=>({immersive:mockImmersive})}));
jest.mock('~/components/ui/Header',()=>({__esModule:true,default:()=> React.createElement('header',null,'Workspace header')}));
jest.mock('react-router-dom',()=>({Outlet:function Outlet(){
 const [value,setValue]=React.useState('');
 React.useEffect(()=>{mockMounts++;},[]);
 return React.createElement('input',{'aria-label':'Unsaved editor buffer',value,onChange:e=>setValue(e.target.value)});
}}));
const Workspace=require('../../src/routes/Layouts/Workspace').default;
afterEach(()=>{cleanup();mockSmall=false;mockImmersive=false;mockSidebar=false;mockMounts=0;});
test('responsive and immersive layout changes keep the routed editor mounted and preserve unsaved input',()=>{
 const view=render(React.createElement(Workspace));
 fireEvent.change(screen.getByLabelText('Unsaved editor buffer'),{target:{value:'unsaved node prompt'}});
 mockSmall=true;mockSidebar=true;view.rerender(React.createElement(Workspace));
 expect(screen.getByLabelText('Unsaved editor buffer').value).toBe('unsaved node prompt');
 expect(view.container.firstChild.style.transform).toBe('translateX(min(85vw, 380px))');
 mockImmersive=true;view.rerender(React.createElement(Workspace));
 expect(view.container.firstChild.style.transform).toBe('none');
 expect(screen.queryByText('Workspace header')).toBeNull();
 mockSmall=false;view.rerender(React.createElement(Workspace));
 expect(screen.getByLabelText('Unsaved editor buffer').value).toBe('unsaved node prompt');
 expect(mockMounts).toBe(1);
});
