import assert from 'node:assert/strict';
import {computePlacement,outlineEdges,horizontalDisplacement,distanceToPoint} from './placement.mjs';
const c={distance:30,depth:0,offset:0,height:0,yawDeg:0};
const p={position:{x:0,y:1.6,z:0},forward:{x:0,y:0,z:-1}};
const o=computePlacement(p,c);
assert.deepEqual([o.x,o.y,o.z],[0,1.6,-30]);
assert.equal(computePlacement({...p,forward:{x:0,y:-1/10,z:-1}},c).y,-1.4);
assert.equal(computePlacement(p,{...c,offset:-2}).x,-2);
assert.equal(computePlacement(p,{...c,depth:3}).z,-33);
assert.equal(computePlacement(p,{...c,height:2}).y,3.6);
assert.equal(computePlacement(p,{...c,yawDeg:90}).yaw,Math.PI/2);
const edges=outlineEdges(25,18,3);
assert.ok(edges.length > 20);
assert.ok(edges.every(([a,b]) => Array.isArray(a) && Array.isArray(b) && a.length === 3 && b.length === 3));
assert.ok(edges.flat().every(([x,y,z])=>x<=0&&x>=-25&&y>=0&&y<=18&&z<=0&&z>=-3));
assert.ok(edges.some(([[x1,y1,z1],[x2,y2,z2]]) => y1 !== y2 && z1 === 0 && z2 === 0)); // front crenel drops
assert.ok(edges.some(([[x1,y1,z1],[x2,y2,z2]]) => z1 !== z2 && x1 === x2 && y1 === y2)); // thickness connectors
assert.equal(horizontalDisplacement(p.position,{x:3,y:9,z:4}),5);
assert.equal(distanceToPoint({x:0,y:1.6,z:-5},o),25);
assert.equal(distanceToPoint({x:0,y:1.6,z:5},o),35);
assert.throws(()=>computePlacement({...p,forward:{x:0,y:1,z:0}},c));
console.log('All placement tests passed');
