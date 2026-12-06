import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installAutoHistory } from './auto-history.js'

function fixture() {
  let time=5000, frameId=0, clicks=0
  const listeners=new Map(), frames=new Map()
  class Element {
    constructor() { this.parentElement=null; this.isConnected=true; this.scrollTop=0; this.scrollHeight=0; this.clientHeight=100; this.classList=[] }
    closest(selector) { if (selector==='[data-conversation-scroll]') return this.outer ?? this.parentElement?.closest(selector); if(selector==='[data-chat-flow]')return this.flow ?? this.parentElement?.closest(selector); return null }
    querySelector() { return undefined }
    getBoundingClientRect() { return { top:0, bottom:100 } }
  }
  const view={Element,performance:{now:()=>time},requestAnimationFrame:callback=>{const id=++frameId;frames.set(id,callback);return id},cancelAnimationFrame:id=>frames.delete(id),getComputedStyle:node=>({overflowY:node.overflowY ?? 'visible'})}
  const doc={defaultView:view,addEventListener(type,fn){listeners.set(type,fn)},removeEventListener(type){listeners.delete(type)}}
  const scroller=new Element(),list=new Element(),flow=new Element(),container=new Element(),button=new Element(),slot=new Element(),text=new Element()
  scroller.outer=scroller; list.parentElement=scroller; flow.parentElement=list; flow.flow=flow; text.parentElement=flow
  scroller.querySelector=selector=>selector==='[data-chat-flow]'?flow:undefined
  flow.children=[container,slot];container.nextElementSibling=slot;slot.matches=selector=>selector==='[data-slot="conversation.chat.flow"]'
  container.querySelector=selector=>selector===':scope > button'?button:undefined
  button.disabled=false;button.getClientRects=()=>[{}];button.getBoundingClientRect=()=>({top:24,bottom:46});button.click=()=>{clicks++}
  const fire=(type,target,extra={})=>listeners.get(type)?.({target,...extra})
  const flush=()=>{const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn())}
  return {doc,view,scroller,flow,text,button,fire,flush,advance:ms=>{time+=ms},clicks:()=>clicks,listeners}
}

test('loads older history on upward intent near the visible history edge',()=>{
  const f=fixture(), dispose=installAutoHistory(f.doc)
  f.fire('wheel',f.text,{deltaY:-1});f.flush();assert.equal(f.clicks(),1)
  f.fire('wheel',f.text,{deltaY:-1});f.flush();assert.equal(f.clicks(),1)
  f.advance(1200);f.button.disabled=true;f.fire('wheel',f.text,{deltaY:-1});f.flush();assert.equal(f.clicks(),1)
  f.button.disabled=false;f.button.getBoundingClientRect=()=>({top:-100,bottom:-80})
  f.fire('wheel',f.text,{deltaY:-1});f.flush();assert.equal(f.clicks(),1)
  f.button.getBoundingClientRect=()=>({top:24,bottom:46})
  f.fire('wheel',f.text,{deltaY:1});f.flush();assert.equal(f.clicks(),1)
  f.fire('wheel',f.text,{deltaY:-1});f.flush();assert.equal(f.clicks(),2)
  dispose();f.advance(1200);f.fire('wheel',f.text,{deltaY:-1});f.flush();assert.equal(f.clicks(),2)
})

test('handles scrollbars and keyboard while ignoring nested scrollable content',()=>{
  const f=fixture(),dispose=installAutoHistory(f.doc)
  f.scroller.scrollTop=200;f.fire('pointerdown',f.scroller);f.scroller.scrollTop=0;f.fire('scroll',f.scroller);f.flush();assert.equal(f.clicks(),1)
  f.advance(1200);f.fire('keydown',f.text,{key:'Home'});f.flush();assert.equal(f.clicks(),2)
  f.advance(1200);const nested=new f.view.Element();nested.parentElement=f.flow;nested.scrollHeight=1000;nested.clientHeight=100;nested.scrollTop=100;nested.overflowY='auto'
  f.fire('wheel',nested,{deltaY:-1});f.flush();assert.equal(f.clicks(),2)
  dispose();assert.equal(f.listeners.size,0)
})
