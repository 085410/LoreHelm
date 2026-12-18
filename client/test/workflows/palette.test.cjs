/* global jest,test,expect,afterEach */
const React = require('react');
const {render,screen,fireEvent,cleanup}=require('@testing-library/react');
jest.mock('~/hooks',()=>({useLocalize:()=>key=>require('../../src/locales/zh-Hans/translation.json')[key]??require('../../src/locales/en/translation.json')[key]??key}));
jest.mock('~/utils',()=>({cn:jest.requireActual('../../src/utils/cn').default}));
const Picker=require('../../src/components/BusinessSkills/Workflows/Picker').default;
afterEach(cleanup);
test('the palette offers ten flat rows with MCP tools configured inside LLM, and preserves builtin dispatch',()=>{
 const add=jest.fn();render(<Picker disabled={false} onAdd={add}/>);
 const names=['Start','输入','输出','End','LLM','内置插件','代码','条件分支','循环','子工作流'];
 const buttons=screen.getAllByRole('button');
 expect(buttons).toHaveLength(10);
 names.forEach((name,index)=>expect(buttons[index].textContent.startsWith(name)).toBe(true));
 expect(screen.queryByRole('group')).toBeNull();
 expect(screen.getAllByRole('heading')).toHaveLength(1);
 expect(screen.queryByTestId('workflow-add-tool-mcp')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:/^内置插件 /}));
 expect(add).toHaveBeenLastCalledWith('tool','builtin');
 expect(screen.getByRole('button',{name:/^循环 /}).disabled).toBe(true);
});
test('node search searches the flat descriptions and never exposes category controls',()=>{
 render(<Picker disabled={false} onAdd={()=>{}}/>);
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'受控环境'}});
 expect(screen.getAllByRole('button')).toHaveLength(1);
 expect(screen.getByRole('button',{name:/^代码 /})).toBeTruthy();
 expect(screen.queryByText('工具与计算')).toBeNull();
});
