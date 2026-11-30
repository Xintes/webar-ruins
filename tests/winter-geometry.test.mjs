import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, wallTransform, horizontalDisplacement } from '../spatial-test/winter/geometry.mjs';
const A={x:0,y:8,z:0}, B={x:6,y:8,z:0};
const pose=(o,p)=>{const d={x:p.x-o.x,y:p.y-o.y,z:p.z-o.z};const n=Math.hypot(d.x,d.y,d.z);return {position:o,forward:{x:d.x/n,y:d.y/n,z:d.z/n}}};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} ≠ ${b}`);
const start={x:2,y:1.6,z:10};
const cfg={distance:Math.hypot(start.x,start.z),baseline:0};
function check(frame){near(frame.origin.x,A.x);near(frame.origin.y,A.y);near(frame.origin.z,A.z);near(frame.width,6);near(frame.yaw,0);}
test('first calibration by measured horizontal distance',()=>check(calibrate(pose(start,A),pose(start,B),cfg)));
test('known width reproduces scene from 5 different positions',()=>{for(const p of [{x:-3,y:1.5,z:8},{x:0,y:2,z:15},{x:4,y:1.6,z:11},{x:10,y:1.7,z:9},{x:5,y:1,z:20}])check(calibrate(pose(p,A),pose(p,B),{distance:10,baseline:6}));});
test('different camera position at second tap',()=>check(calibrate(pose(start,A),pose({x:2.12,y:1.63,z:10.05},B),{distance:10,baseline:6})));
test('reverse points rejected',()=>assert.throws(()=>calibrate(pose(start,B),pose(start,A),{distance:10,baseline:6})));
test('walk away between taps rejected',()=>assert.throws(()=>calibrate(pose(start,A),pose({x:5,y:1.6,z:10},B),{distance:10,baseline:6})));
test('near horizon rejected',()=>assert.throws(()=>calibrate(pose(start,{x:0,y:1.6,z:0}),pose(start,B),cfg)));
test('wall remains fixed under camera movement',()=>{const f=calibrate(pose(start,A),pose(start,B),cfg);const s={offset:-1,depth:2,height:-8,yawDeg:0,scale:.5};const w=wallTransform(f,s);near(w.x,-1);near(w.y,0);near(w.z,2);near(w.scale,.5);near(horizontalDisplacement(start,{...start,z:12}),2);assert.deepEqual(wallTransform(f,s),w);});
test('rotated facade',()=>{const a={x:3,y:12,z:4},b={x:3,y:12,z:-3},p={x:13,y:1.7,z:1};const f=calibrate(pose(p,a),pose(p,b),{distance:10,baseline:7});near(f.origin.x,3);near(f.origin.y,12);near(f.origin.z,4);near(f.yaw,Math.PI/2);const w=wallTransform(f,{offset:2,height:-12,depth:1,yawDeg:0,scale:1});near(w.x,4);near(w.z,2);});
