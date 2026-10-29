import type { OutlineCommand, TextBounds } from './types.js';
export type Matrix=readonly [number,number,number,number,number,number];
export const point=(m:Matrix,x:number,y:number):[number,number]=>[m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
export function transformCommands(commands:readonly OutlineCommand[],matrix:Matrix):OutlineCommand[] {
  return commands.map(command=>{
    const values:number[]=[];
    for(let i=0;i<command.values.length;i+=2)values.push(...point(matrix,command.values[i],command.values[i+1]));
    if(!values.every(Number.isFinite))throw new Error('字形变换产生了无效坐标');
    return {type:command.type,values} as OutlineCommand;
  });
}
export function unionBounds(bounds:readonly TextBounds[]):TextBounds {
  if(!bounds.length)return {x:0,y:0,width:0,height:0};
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const b of bounds){left=Math.min(left,b.x);top=Math.min(top,b.y);right=Math.max(right,b.x+b.width);bottom=Math.max(bottom,b.y+b.height);}
  return {x:left,y:top,width:right-left,height:bottom-top};
}
export function transformBounds(b:TextBounds,m:Matrix):TextBounds {
  const points=[point(m,b.x,b.y),point(m,b.x+b.width,b.y),point(m,b.x+b.width,b.y+b.height),point(m,b.x,b.y+b.height)];
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);return {x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
}
export function outlineBounds(commands:readonly OutlineCommand[]):TextBounds {
  let x=0,y=0,sx=0,sy=0,minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  const add=(a:number,b:number)=>{minX=Math.min(minX,a);minY=Math.min(minY,b);maxX=Math.max(maxX,a);maxY=Math.max(maxY,b);};
  const quadratic=(p0:number,p1:number,p2:number,t:number)=>(1-t)*(1-t)*p0+2*(1-t)*t*p1+t*t*p2;
  const cubic=(p0:number,p1:number,p2:number,p3:number,t:number)=>{const u=1-t;return u*u*u*p0+3*u*u*t*p1+3*u*t*t*p2+t*t*t*p3;};
  const roots=(p0:number,p1:number,p2:number,p3:number)=>{
    const a=-p0+3*p1-3*p2+p3,b=2*(p0-2*p1+p2),c=p1-p0;
    if(a===0)return b===0?[]:[-c/b];const d=b*b-4*a*c;if(d<0)return [];const s=Math.sqrt(d);return [(-b+s)/(2*a),(-b-s)/(2*a)];
  };
  for(const command of commands){
    if(command.type==='M'){const p=command.values;x=p[0];y=p[1];sx=x;sy=y;add(x,y);}
    else if(command.type==='L'){const p=command.values;add(x,y);x=p[0];y=p[1];add(x,y);}
    else if(command.type==='Q'){const p=command.values;add(x,y);add(p[2],p[3]);const tx=(x-p[0])/(x-2*p[0]+p[2]),ty=(y-p[1])/(y-2*p[1]+p[3]);for(const t of [tx,ty])if(t>0&&t<1)add(quadratic(x,p[0],p[2],t),quadratic(y,p[1],p[3],t));x=p[2];y=p[3];}
    else if(command.type==='C'){const p=command.values;add(x,y);add(p[4],p[5]);for(const t of [...roots(x,p[0],p[2],p[4]),...roots(y,p[1],p[3],p[5])])if(t>0&&t<1)add(cubic(x,p[0],p[2],p[4],t),cubic(y,p[1],p[3],p[5],t));x=p[4];y=p[5];}
    else {add(x,y);x=sx;y=sy;add(x,y);}
  }
  return minX===Infinity?{x:0,y:0,width:0,height:0}:{x:minX,y:minY,width:maxX-minX,height:maxY-minY};
}
