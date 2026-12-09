import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const runtime = process.env.DSH_TEST_RUNTIME;

function teamComponents(source, React, require) {
  const start = source.indexOf('\t\tfunction MappingSettings('), end = source.indexOf('\n\t\t// src/client/studio/StudioLayout', start);
  const Canvas = ({ nodes }) => React.createElement('div', { className: 'wf-canvas' }, nodes.map(node => React.createElement('button', { key: node.id, 'data-wf-node-id': node.id }, node.data.label)));
  return new Function('react', 'remoteCall', 'Toolbar', 'react_jsx_runtime', 'flowToCanvas', 'GraphCanvas', `${source.slice(start,end)};return {TeamManager,TeamSessionList};`)(
    { ...React, default: React }, async () => [], ({teamControls}) => React.createElement('div', {className:'wf-toolbar'}, teamControls), require('react/jsx-runtime'), flow => ({nodes:flow.nodes, edges:flow.lines}), Canvas);
}

test('team page renders relationships and submits a model selection', {skip: !runtime}, async () => {
  const require = createRequire(`${runtime}/package.json`), React = require('react'), {createRoot} = require('react-dom/client'), {JSDOM} = require('jsdom');
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  const start = source.indexOf('\t\tfunction TeamManager('), end = source.indexOf('\n\t\t// src/client/studio/StudioLayout', start);
  assert.ok(start >= 0 && end > start);
  const component = teamComponents(source, React, require).TeamManager;
  const dom = new JSDOM('<div id="root"></div>', {url:'http://localhost/'});
  const previous = {window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT};
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [], team = {id:'root', title:'测试团队', members:[{id:'child', name:'工程师', phase:'active', model:{provider:'p',model:'m'}}]};
  const remote = {async call() {return {teams:[team],errors:[]}}};
  const nativeRemote = {session:{async selectModel(payload) {calls.push(payload);return {ok:true}}}};
  const root = createRoot(dom.window.document.querySelector('#root'));
  try {
    await React.act(async () => {root.render(React.createElement(component,{remote,nativeRemote,workflows:[],models:[{provider:'p',model:'m',efforts:[{id:'high',name:'High'}]}],data:{teams:[team],errors:[]},selected:'root',refresh(){},copy:{togglePanels:'切换面板'},graphCopy:{},onOpenWorkflow(){}}));});
    assert.match(dom.window.document.body.textContent,/测试团队/);
    const button = [...dom.window.document.querySelectorAll('button')].find(node => node.textContent.includes('工程师'));
    await React.act(async () => button.click());
    const selects = dom.window.document.querySelectorAll('select'); assert.equal(selects.length,2);
    assert.equal(selects[0].value, 'p\nm');
    await React.act(async () => {selects[1].value='high'; selects[1].dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
    await React.act(async () => [...dom.window.document.querySelectorAll('button')].find(node => node.textContent==='保存模型设置').click());
    assert.deepEqual(calls,[{sessionId:'child',provider:'p',model:'m',reasoningEffort:'high'}]);
    assert.match(dom.window.document.body.textContent,/模型设置已保存/);
  } finally { await React.act(async () => root.unmount()); dom.window.close(); globalThis.window=previous.window; globalThis.document=previous.document; globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act; }
});

test('the current model remains visible when it is absent from the model catalog', {skip: !runtime}, async () => {
  const require=createRequire(`${runtime}/package.json`), React=require('react'), {createRoot}=require('react-dom/client'), {JSDOM}=require('jsdom');
  const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8'), {TeamManager}=teamComponents(source,React,require);
  const dom=new JSDOM('<div id="root"></div>'), previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};
  globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const team={id:'root',title:'团队',members:[{id:'a',name:'工程师',model:{provider:'p',model:'m',reasoningEffort:'high'}}]}, root=createRoot(dom.window.document.querySelector('#root'));
  try {
    await React.act(async()=>root.render(React.createElement(TeamManager,{remote:{},nativeRemote:{},workflows:[],models:[],data:{teams:[team]},selected:'root',refresh(){},copy:{},graphCopy:{}})));
    await React.act(async()=>[...dom.window.document.querySelectorAll('button')].find(item=>item.textContent==='工程师').click());
    const selects=dom.window.document.querySelectorAll('select');
    assert.equal(selects[0].value,'p\nm'); assert.match(selects[0].selectedOptions[0].textContent,/p \/ m/);
    assert.equal(selects[1].value,'high');
  } finally {await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('page and navigation use the same native main panel identity', {skip: !runtime}, async () => {
  const require = createRequire(`${runtime}/package.json`), React = require('react'), {JSDOM} = require('jsdom');
  const dom = new JSDOM('<html><head></head><body></body></html>',{url:'http://localhost/'});
  const {runInNewContext} = await import('node:vm');
  const source = await readFile(new URL('../lib/client.js', import.meta.url),'utf8');
  let plugin; const entries=[]; const slots={inject(_name, factory){ return factory() },register(options, component){ entries.push({options,component});return ()=>{} }};
  const ctx={provide(){},effect(fn){return fn()},inject(_names, fn){fn(this)},get(name){return name==='slots'?slots:name==='locale'?{register(){},subscribe(){return ()=>{}}}:undefined}};
  const document=dom.window.document;
  const window={__ModuleLoader__:{load(input){plugin=input.factory(name=>name==='react'?React:name==='react/jsx-runtime'?require('react/jsx-runtime'):{createRoot:()=>({render(){},unmount(){}})})}}};
  runInNewContext(source,{window,document,navigator:dom.window.navigator,console,fetch:()=>{},setTimeout,clearTimeout,URL,AbortController,Set,Map});
  try { plugin.apply(ctx); const main=entries.find(item=>item.options.name==='main'); const sidebar=entries.find(item=>item.options.name==='sidebar.panellist'); assert.ok(main && sidebar); assert.equal(main.options.key, sidebar.options.id); assert.ok(!entries.some(item=>item.options.name==='sidebar.right.pane.tab')); }
  finally {dom.window.close()}
});

test('workflow node control applies model changes to the associated session', {skip: !runtime}, async () => {
  const require=createRequire(`${runtime}/package.json`), React=require('react'), {createRoot}=require('react-dom/client'), {JSDOM}=require('jsdom');
  const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8');
  const start=source.indexOf('\t\tfunction LiveAgentModel('), end=source.indexOf('\n\t\tfunction Inspector(',start);
  assert.ok(start>=0&&end>start);
  const Component=new Function('react',`${source.slice(start,end)}; return LiveAgentModel;`)({...React,default:React});
  const dom=new JSDOM('<div id="root"></div>');
  const previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};
  globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const calls=[], root=createRoot(dom.window.document.querySelector('#root'));
  try {
    await React.act(async()=>root.render(React.createElement(Component,{sessionId:'child-7',models:[{provider:'p',model:'m',efforts:[{id:'high',name:'High'}]}],nativeRemote:{session:{async selectModel(value){calls.push(value);return {ok:true}}}}})));
    const selects=dom.window.document.querySelectorAll('select');
    await React.act(async()=>{selects[0].value='p\nm';selects[0].dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
    await React.act(async()=>{selects[1].value='high';selects[1].dispatchEvent(new dom.window.Event('change',{bubbles:true}));});
    await React.act(async()=>dom.window.document.querySelector('button').click());
    assert.deepEqual(calls,[{sessionId:'child-7',provider:'p',model:'m',reasoningEffort:'high'}]);
  } finally {await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('family and flow views switch, and generation targets the selected team', {skip: !runtime}, async () => {
  const require=createRequire(`${runtime}/package.json`),React=require('react'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom');
  const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8');
  const start=source.indexOf('\t\tfunction MappingSettings('),end=source.indexOf('\n\t\t// src/client/studio/StudioLayout',start);
  const Manager=teamComponents(source,React,require).TeamManager;
  const dom=new JSDOM('<div id="root"></div>'),previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};
  globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const calls=[],remote={async call(endpoint,args){calls.push({endpoint,args});if(endpoint==='team-directory')return {teams:[{id:'root',title:'团队',members:[{id:'a',name:'工程师'}]}],errors:[]};return {id:'new-flow'}}};
  let generated=0;const root=createRoot(dom.window.document.querySelector('#root'));
  try {
    await React.act(async()=>root.render(React.createElement(Manager,{remote,nativeRemote:{},workflows:[],models:[],data:{teams:[{id:'root',title:'团队',members:[{id:'a',name:'工程师'}]}],errors:[]},selected:'root',refresh(){},copy:{togglePanels:'切换面板'},graphCopy:{},onOpenWorkflow(){},async onGenerated(){generated++}})));
    assert.match(dom.window.document.body.textContent,/工程师/);
    assert.ok(dom.window.document.querySelector('.wf-team-graph .wf-team-modes'));
    assert.equal(dom.window.document.querySelector('.wf-toolbar .wf-team-modes'), null);
    await React.act(async()=>[...dom.window.document.querySelectorAll('button')].find(item=>item.textContent==='流程图').click());
    assert.match(dom.window.document.body.textContent,/此会话没有流程/);
    await React.act(async()=>[...dom.window.document.querySelectorAll('button')].find(item=>item.textContent==='映射当前团队关系到流程图').click());
    assert.equal(generated,1);assert.deepEqual(calls.find(item=>item.endpoint==='team-map-generate').args,{sessionId:'root'});
    await React.act(async()=>[...dom.window.document.querySelectorAll('button')].find(item=>item.textContent==='谱系图').click());
    assert.match(dom.window.document.body.textContent,/工程师/);
  } finally {await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('model settings persist the selected provider and model', {skip: !runtime}, async () => {
 const require=createRequire(`${runtime}/package.json`),React=require('react'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom');
 const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),start=source.indexOf('\t\tfunction MappingSettings('),end=source.indexOf('\n\t\tfunction TeamFlowPreview(',start);const calls=[];
 const call=async(endpoint,args)=>{calls.push({endpoint,args});return endpoint==='models'?[{provider:'p',model:'m'}]:endpoint==='team-map-settings'?{provider:'',model:''}:{};};
 const Component=new Function('react','remoteCall',`${source.slice(start,end)};return MappingSettings;`)({...React,default:React},call);
 const dom=new JSDOM('<div id="root"></div>'),previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;const root=createRoot(dom.window.document.querySelector('#root'));
 try { await React.act(async()=>root.render(React.createElement(Component,{})));const select=dom.window.document.querySelector('select');await React.act(async()=>{select.value='p\nm';select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});await React.act(async()=>dom.window.document.querySelector('button').click());assert.deepEqual(calls.find(item=>item.endpoint==='team-map-settings-save').args,{provider:'p',model:'m'});assert.match(dom.window.document.body.textContent,/模型设置已保存/);}
 finally {await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('flow view shows the saved workflow graph', {skip: !runtime}, async () => {
 const require=createRequire(`${runtime}/package.json`),React=require('react'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom');
 const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),start=source.indexOf('\t\tfunction TeamFlowPreview('),end=source.indexOf('\n\t\tfunction TeamSessionList(',start);
 let received;const GraphCanvas=props=>{received=props;return React.createElement('div',{className:'wf-canvas'},props.nodes.map(node=>React.createElement('span',{key:node.id},node.data.label)))};
 const Component=new Function('react','react_jsx_runtime','flowToCanvas','GraphCanvas',`${source.slice(start,end)};return TeamFlowPreview;`)({...React,default:React},require('react/jsx-runtime'),flow=>({nodes:flow.nodes,edges:flow.lines}),GraphCanvas);
 const dom=new JSDOM('<div id="root"></div>'),previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;const root=createRoot(dom.window.document.querySelector('#root'));
 const flow={nodes:[{id:'a',kind:'start',position:{x:0,y:0},data:{label:'启动'}},{id:'b',kind:'agent',position:{x:300,y:0},data:{label:'开发'}}],lines:[{id:'e',source:'a',target:'b',sourceHandle:'flow-out'}]};
 try{await React.act(async()=>root.render(React.createElement(Component,{flow,copy:{}})));assert.match(dom.window.document.body.textContent,/启动/);assert.match(dom.window.document.body.textContent,/开发/);assert.equal(received.edges.length,1);assert.equal(received.readOnly,true)}finally{await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('team list and canvas share selection and the canvas toolbar', {skip: !runtime}, async () => {
 const require=createRequire(`${runtime}/package.json`),React=require('react'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom');
 const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),start=source.indexOf('\t\tfunction MappingSettings('),end=source.indexOf('\n\t\t// src/client/studio/StudioLayout',start);
 const {TeamManager,TeamSessionList}=teamComponents(source,React,require);
 const dom=new JSDOM('<div id="root"></div>'),previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;const root=createRoot(dom.window.document.querySelector('#root'));
 const data={teams:[{id:'one',title:'团队一',members:[{id:'a',name:'甲'}]},{id:'two',title:'团队二',members:[{id:'b',name:'乙'}]}],errors:[]};
 function Harness(){const [selected,setSelected]=React.useState('one');return React.createElement('div',null,React.createElement('aside',{className:'wf-docrail'},React.createElement(TeamSessionList,{data,selected,onSelect:setSelected,query:''})),React.createElement('div',{className:'wf-canvas-shell'},React.createElement(TeamManager,{data,selected,refresh(){},remote:{},nativeRemote:{},models:[],workflows:[],onGenerated(){},onOpenWorkflow(){},copy:{togglePanels:'切换面板'},graphCopy:{}})))}
 try{await React.act(async()=>root.render(React.createElement(Harness)));const doc=dom.window.document;assert.equal(doc.querySelector('.wf-docrail').querySelectorAll('button').length,2);assert.match(doc.querySelector('.wf-canvas-shell').textContent,/甲/);assert.ok(doc.querySelector('.wf-canvas-shell .wf-toolbar'));await React.act(async()=>[...doc.querySelectorAll('.wf-docrail button')].find(node=>node.textContent.includes('团队二')).click());assert.match(doc.querySelector('.wf-canvas-shell').textContent,/乙/);assert.doesNotMatch(doc.querySelector('.wf-canvas-shell').textContent,/甲/);}
 finally{await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('team sessions render in the existing resource panel', {skip: !runtime}, async () => {
 const require=createRequire(`${runtime}/package.json`),React=require('react'),jsx=require('react/jsx-runtime'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom');
 const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8');
 const a=source.indexOf('\t\tfunction TeamSessionList('),b=source.indexOf('\n\t\tfunction TeamManager(',a);
 const List=new Function('react',`${source.slice(a,b)};return TeamSessionList;`)({...React,default:React});
 const start=source.indexOf('\t\tfunction LeftPanel('),end=source.indexOf('\n\t\t// src/client/components/sidebar/BottomPanel',start);
 const model=()=>({tabs:[{key:'workflow',label:'工作流'},{key:'team',label:'团队管理'}],sections:[],emptyHint:null});
 const Panel=new Function('react','react_jsx_runtime','buildLibraryModel','ASSET_HISTORY_SECTIONS','TeamSessionList','SOURCE_DEFS',`${source.slice(start,end)};return LeftPanel;`)({...React,default:React},jsx,model,{workflow:'w',role:'r',experience:'e'},List,[]);
 const dom=new JSDOM('<div id="root"></div>'),previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;const root=createRoot(dom.window.document.querySelector('#root'));let chosen;
 const data={teams:[{id:'s',title:'示例团队',cwd:'/project',members:[{id:'a'}]}],errors:[]};
 try{await React.act(async()=>root.render(React.createElement(Panel,{copy:{libSearchAria:'搜索',libSearchPlaceholder:'搜索'},libTab:'team',librarySource:'template',libSearch:'',onSetLibSearch(){},onSetTab(){},open:true,width:240,flowTemplates:[],teamDirectory:data,teamSelected:'',onSelectTeam:id=>{chosen=id}})));const doc=dom.window.document;assert.ok(doc.querySelector('.wf-docrail .wf-team-session-list'));await React.act(async()=>[...doc.querySelectorAll('.wf-docitem')].find(item=>item.textContent.includes('示例团队')).click());assert.equal(chosen,'s');assert.equal(doc.querySelector('.wf-lib-source'),null);}
 finally{await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('team controls use the existing canvas toolbar and its panel toggle', {skip: !runtime}, async () => {
 const require=createRequire(`${runtime}/package.json`),React=require('react'),jsx=require('react/jsx-runtime'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom');
 const source=await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),start=source.indexOf('\t\tfunction Toolbar('),end=source.indexOf('\n\t\t// src/client/components/modal/Modal',start);
 const Toolbar=new Function('react','react_jsx_runtime',`${source.slice(start,end)};return Toolbar;`)({...React,default:React},jsx);
 const dom=new JSDOM('<div id="root"></div>'),previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;const root=createRoot(dom.window.document.querySelector('#root'));let toggles=0;
 try{await React.act(async()=>root.render(React.createElement(Toolbar,{copy:{togglePanels:'切换面板'},onTogglePanels(){toggles++},teamControls:React.createElement('button',null,'谱系图')})));const toolbar=dom.window.document.querySelector('.wf-toolbar');assert.ok(toolbar);assert.match(toolbar.textContent,/谱系图/);await React.act(async()=>toolbar.querySelector('[aria-label="切换面板"]').click());assert.equal(toggles,1);}
 finally{await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});

test('team flow preview renders the actual workflow canvas', {skip: !runtime}, async () => {
 const require=createRequire(`${runtime}/package.json`),React=require('react'),{createRoot}=require('react-dom/client'),{JSDOM}=require('jsdom'),{runInNewContext}=await import('node:vm');
 const original=await readFile(new URL('../lib/client.js',import.meta.url),'utf8');
 const source=original.replace('return module.exports;', 'exports.__test = { TeamFlowPreview, teamFamilyFlow, TAB_DEFS, zh }; return module.exports;');
 const dom=new JSDOM('<html><head></head><body><div id="root"></div></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
 const previous={window:globalThis.window,document:globalThis.document,act:globalThis.IS_REACT_ACT_ENVIRONMENT};globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 let plugin;dom.window.__ModuleLoader__={load(input){plugin=input.factory(name=>name==='react'?React:name==='react/jsx-runtime'?require('react/jsx-runtime'):require('react-dom/client'))}};
 runInNewContext(source,{window:dom.window,document:dom.window.document,navigator:dom.window.navigator,console,fetch:()=>{},setTimeout,clearTimeout,URL,AbortController,Set,Map,requestAnimationFrame:dom.window.requestAnimationFrame.bind(dom.window),cancelAnimationFrame:dom.window.cancelAnimationFrame.bind(dom.window)});
 const root=createRoot(dom.window.document.querySelector('#root'));
 const flow={id:'f',name:'流程',nodes:[{id:'a',kind:'start',position:{x:0,y:0},data:{label:'启动'}},{id:'b',kind:'agent',position:{x:300,y:0},data:{label:'开发'}}],lines:[{id:'e',source:'a',target:'b',sourceHandle:'flow-out',targetHandle:'flow-in'}]};
 let selected;
 try{
  const copy={...plugin.__test.zh,modeName:()=>''};
  assert.equal(plugin.__test.TAB_DEFS[0].key,'team');
  await React.act(async()=>root.render(React.createElement(plugin.__test.TeamFlowPreview,{flow,copy,onNodeSelect:id=>{selected=id}})));
  const doc=dom.window.document;assert.ok(doc.querySelector('.wf-canvas.is-readonly'));assert.equal(doc.querySelectorAll('[data-wf-node-id]').length,2);
  await React.act(async()=>doc.querySelector('[data-wf-node-id="b"]').dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true})));assert.equal(selected,'b');
  const family=plugin.__test.teamFamilyFlow({id:'root',title:'团队',members:[{id:'child',name:'工程师'}]});
  await React.act(async()=>root.render(React.createElement(plugin.__test.TeamFlowPreview,{key:'family',flow:family,copy,onNodeSelect:id=>{selected=id}})));
  assert.equal(doc.querySelectorAll('[data-wf-node-id]').length,2);assert.ok(doc.querySelector('path[marker-end]'));
  const stage=doc.querySelector('.wf-graph__stage'), beforeZoom=stage.style.transform;
  await React.act(async()=>doc.querySelector('.wf-graph__controls button').click());assert.notEqual(stage.style.transform,beforeZoom);
  const node=doc.querySelector('[data-wf-node-id="family-member-0"]'), initial=node.style.left;
  await React.act(async()=>node.dispatchEvent(new dom.window.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:100,clientY:100})));
  await React.act(async()=>{dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove',{bubbles:true,clientX:160,clientY:140}));dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup',{bubbles:true,clientX:160,clientY:140}));});
  assert.notEqual(node.style.left,initial);
 }
 finally{await React.act(async()=>root.unmount());dom.window.close();globalThis.window=previous.window;globalThis.document=previous.document;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;}
});
