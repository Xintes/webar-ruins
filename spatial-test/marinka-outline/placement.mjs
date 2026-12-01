// Coordinates are in metres. The right lower front corner is the anchor.
export function computePlacement(pose, c) {
  const f=pose.forward, p=pose.position;
  const n=Math.hypot(f.x,f.z);
  if (!Number.isFinite(n)||n<0.12) throw new Error('Наведите камеру ближе к горизонту.');
  const fx=f.x/n, fz=f.z/n, rx=-fz, rz=fx;
  return {x:p.x+fx*(c.distance+c.depth)+rx*c.offset,
          y:p.y+f.y/n*c.distance+c.height,
          z:p.z+fz*(c.distance+c.depth)+rz*c.offset,
          yaw:Math.atan2(-fx,-fz)+c.yawDeg*Math.PI/180};
}

function crenelProfile(length, height) {
  const merlonCount = Math.max(4, Math.min(10, Math.round(length / 3.4)));
  const step = length / merlonCount;
  const merlon = step * 0.62;
  const crenel = step - merlon;
  const drop = Math.min(Math.max(height * 0.1, 0.55), 1.45);
  const pts = [[0, height]];
  let x = 0;
  for (let i = 0; i < merlonCount; i += 1) {
    const merlonEnd = Math.max(-length, -(i * step + merlon));
    pts.push([merlonEnd, height]);
    if (merlonEnd <= -length + 1e-6) break;
    pts.push([merlonEnd, height - drop]);
    const crenelEnd = Math.max(-length, -((i + 1) * step));
    pts.push([crenelEnd, height - drop]);
    pts.push([crenelEnd, height]);
    x = crenelEnd;
    if (x <= -length + 1e-6) break;
  }
  const last = pts[pts.length - 1];
  if (last[0] !== -length || last[1] !== height) {
    if (last[1] !== height) pts.push([last[0], height]);
    if (last[0] !== -length) pts.push([-length, height]);
  }
  return pts;
}

function polylineEdges(points, z) {
  const edges = [];
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    edges.push([[x1, y1, z], [x2, y2, z]]);
  }
  return edges;
}

export function outlineEdges(length,height,thickness) {
  const frontTop = crenelProfile(length, height);
  const backTop = frontTop.map(([x,y]) => [x,y,-thickness]);
  const edges = [];

  // Bottom perimeter.
  edges.push([[0,0,0],[-length,0,0]]);
  edges.push([[0,0,-thickness],[-length,0,-thickness]]);
  edges.push([[0,0,0],[0,0,-thickness]]);
  edges.push([[-length,0,0],[-length,0,-thickness]]);

  // Front/back castellated top outlines.
  edges.push(...polylineEdges(frontTop, 0));
  edges.push(...polylineEdges(frontTop, -thickness));

  // Visible wall corners.
  edges.push([[0,0,0],[0,height,0]]);
  edges.push([[-length,0,0],[-length,height,0]]);
  edges.push([[0,0,-thickness],[0,height,-thickness]]);
  edges.push([[-length,0,-thickness],[-length,height,-thickness]]);

  // Connect front/back top profile so the volume reads as a wall.
  for (const [x,y] of frontTop) {
    edges.push([[x,y,0],[x,y,-thickness]]);
  }

  return edges;
}
export function horizontalDisplacement(a,b){return Math.hypot(a.x-b.x,a.z-b.z);}
export function distanceToPoint(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
