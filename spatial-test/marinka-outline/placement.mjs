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
export function outlineEdges(length,height,thickness) {
  const a=[0,0,0],b=[-length,0,0],c=[-length,height,0],d=[0,height,0];
  const e=[0,0,-thickness],f=[-length,0,-thickness],g=[-length,height,-thickness],h=[0,height,-thickness];
  return [[a,b],[b,c],[c,d],[d,a],[e,f],[f,g],[g,h],[h,e],[a,e],[b,f],[c,g],[d,h]];
}
export function horizontalDisplacement(a,b){return Math.hypot(a.x-b.x,a.z-b.z);}
export function distanceToPoint(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
