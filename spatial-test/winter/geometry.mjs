// The two masonry corners have the same elevation. WebXR coordinates are metres.
const finite = p => ['x','y','z'].every(k => Number.isFinite(p[k]));
const add = (p,d,t) => ({x:p.x+d.x*t,y:p.y+d.y*t,z:p.z+d.z*t});
const atHeight = (ray,y) => {const t=(y-ray.position.y)/ray.forward.y;return t>0?add(ray.position,ray.forward,t):null;};
const dist = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
export function calibrate(a,b,{distance,baseline=0}){
  for(const r of [a,b]) if(!finite(r.position)||!finite(r.forward)||r.forward.y<.035) throw Error('Наведите прицел на верхние углы кладки, выше горизонта.');
  if(!Number.isFinite(distance)||distance<1||distance>150)throw Error('Введите примерное расстояние 1–150 м.');
  if(dist(a.position,b.position)>1.5) throw Error('При наведении на A и B не отходите с места. Повторите привязку.');
  const approx=a.position.y+distance*a.forward.y/Math.hypot(a.forward.x,a.forward.z);
  let candidates=[approx];
  if(baseline>0){
    // Difference of intersections with a horizontal plane is affine in its height.
    const ax=b.position.x-a.position.x+(approx-b.position.y)*b.forward.x/b.forward.y-(approx-a.position.y)*a.forward.x/a.forward.y;
    const az=b.position.z-a.position.z+(approx-b.position.y)*b.forward.z/b.forward.y-(approx-a.position.y)*a.forward.z/a.forward.y;
    const bx=b.forward.x/b.forward.y-a.forward.x/a.forward.y,bz=b.forward.z/b.forward.y-a.forward.z/a.forward.y;
    const q=bx*bx+bz*bz,l=2*(ax*bx+az*bz),c=ax*ax+az*az-baseline*baseline;
    const disc=l*l-4*q*c;
    if(q<1e-9||disc<0)throw Error('Геометрия не согласуется с шириной фасада. Перенаведитесь на A и B.');
    candidates=[approx+(-l+Math.sqrt(disc))/(2*q),approx+(-l-Math.sqrt(disc))/(2*q)];
  }
  const solutions=candidates.map(y=>({a:atHeight(a,y),b:atHeight(b,y)})).filter(p=>p.a&&p.b&&dist(p.a,p.b)>.5&&dist(p.a,p.b)<100&&dist(a.position,p.a)<150);
  if(!solutions.length)throw Error('Не удалось получить правдоподобную геометрию.');
  solutions.sort((p,q)=>Math.abs(dist(a.position,p.a)-distance)-Math.abs(dist(a.position,q.a)-distance));
  if(solutions.length>1&&Math.abs(dist(a.position,solutions[0].a)-dist(a.position,solutions[1].a))>1)throw Error('Неоднозначная привязка. Повторите A и B с одной позиции.');
  const p=solutions[0], width=dist(p.a,p.b),x=(p.b.x-p.a.x)/width,z=(p.b.z-p.a.z)/width;
  const normal={x:-z,z:x};
  if((a.position.x-p.a.x)*normal.x+(a.position.z-p.a.z)*normal.z<=0)throw Error('Точки A и B перепутаны. A должна быть слева, B справа.');
  return {origin:p.a, end:p.b, width, x,z, yaw:Math.atan2(-z,x), range:dist(a.position,p.a)};
}
export function wallTransform(frame,s){return {x:frame.origin.x+frame.x*s.offset-frame.z*s.depth,y:frame.origin.y+s.height,z:frame.origin.z+frame.z*s.offset+frame.x*s.depth,yaw:frame.yaw+s.yawDeg*Math.PI/180,scale:s.scale};}
export function horizontalDisplacement(a,b){return dist(a,b);}
export function distanceToPoint(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
