import assert from 'node:assert/strict';
import { computePlacement, horizontalDisplacement, distanceToPoint } from '../spatial-test/anchor/placement.mjs';

const config = { distance: 3, offset: -1.5, cameraHeight: 1.5, height: 0, yawDeg: 0, scale: .3 };
const camera = { position: { x: 0, y: 0, z: 0 }, forward: { x: 0, y: 0, z: -1 } };
const base = computePlacement(camera, config);
assert.equal(base.x, -1.5);
assert.equal(base.y, -1.5);
assert.equal(base.z, -3);
assert.equal(base.scale, .3);
assert.equal(base.yaw, 0);
const target = computePlacement(camera, { ...config, offset: 0 });
assert.equal(target.x, 0);
assert.equal(target.z, -3);
const walked = { x: 0, y: 0, z: -1 };
assert.equal(horizontalDisplacement(camera.position, walked), 1);
assert.ok(distanceToPoint(walked, target) < distanceToPoint(camera.position, target));
// Object placement is calculated only on lock. Walking changes camera readings,
// but the saved object coordinates cannot move unless deliberately recalibrated.
assert.deepEqual(computePlacement(camera, config), base);
const right = computePlacement({position: camera.position, forward: {x: 1, y: 0, z: 0}}, config);
assert.equal(right.x, 3);
assert.equal(right.z, -1.5);
assert.throws(() => computePlacement({ position: camera.position, forward: {x: 0, y: 1, z: 0}}, config));
console.log('7 проверок геометрии пройдены');
