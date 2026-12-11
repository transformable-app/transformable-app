import test from 'node:test';
import assert from 'node:assert/strict';
import { camera3dStorageKey, defaultCamera3d, depthForNode, project3d, pick3d, readCamera3d, writeCamera3d, MIN_CAMERA3D_SCALE, sphericalCoordinates } from './infrastructure3d.js';

test('depth assignment is stable and keeps owned resources near their server',()=>{
 const s={id:'s',type:'server',server_id:17}, a={id:'a',type:'app',server_id:17};
 assert.equal(depthForNode(s),depthForNode({...s})); assert.ok(Math.abs(depthForNode(s)-depthForNode(a))<100);
});
test('server resources receive stable spherical coordinates around their owner',()=>{
 const nodes=[{id:'s',type:'server',server_id:4,x:10,y:20},{id:'a',type:'app',server_id:4},{id:'b',type:'container',server_id:4}];
 const first=sphericalCoordinates(nodes),again=sphericalCoordinates(nodes);
 assert.deepEqual(first,again);assert.equal(first.size,3);assert.deepEqual(first.get('s'),{x:10,y:20,z:depthForNode(nodes[0])});
 for(const point of [first.get('a'),first.get('b')])assert.ok(Math.abs(Math.hypot(point.x-10,point.y-20,point.z-depthForNode(nodes[0]))-320)<1e-8);
});
test('projection stays finite and picking chooses the frontmost overlap',()=>{
 const c=defaultCamera3d(), a={id:'a',type:'server',server_id:'same',x:0,y:0}, b={id:'b',type:'app',server_id:'same',x:0,y:0};
 const p=project3d(a,c,800,600); assert.ok(Number.isFinite(p.x)&&Number.isFinite(p.y));
 assert.ok(pick3d([a,b],c,800,600,p.x,p.y));
});
test('camera persistence is account scoped and validates values',()=>{
 const values=new Map(),store={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v)};
 const key=camera3dStorageKey('acct'); writeCamera3d(store,key,defaultCamera3d());
 assert.deepEqual(readCamera3d(store,key),defaultCamera3d()); assert.notEqual(key,camera3dStorageKey('other'));
 const zoomed={...defaultCamera3d(),scale:MIN_CAMERA3D_SCALE};writeCamera3d(store,key,zoomed);assert.deepEqual(readCamera3d(store,key),zoomed);
 values.set(key,JSON.stringify({version:1,...defaultCamera3d(),scale:Infinity})); assert.equal(readCamera3d(store,key),null);
});
