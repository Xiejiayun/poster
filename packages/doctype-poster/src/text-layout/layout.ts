/// <reference path="./vendor-types.d.ts" />
import bidiFactory from 'bidi-js';
import LineBreaker from 'linebreak';
import type { InlineStyle, TextElementV4 } from '../model-v4.js';
import { assertRichText } from '../rich-text.js';
import type { FontService, ResolvedFontSet, ResolvedFontAccess } from './fonts.js';
import { graphemeBoundaries, UNICODE_SEGMENTATION_VERSION } from './unicode.js';
import { scalarEmbeddingLevels } from './scalar-bidi.js';
import { deterministicSinCos } from './deterministic-trig.js';
import { canonical, digestBytes, freezeOwned } from './identity.js';
import { outlineBounds, transformBounds, transformCommands, unionBounds, type Matrix } from './geometry.js';
import type { OutlineCommand, TextBounds, TextLayout, LayoutDiagnostic } from './types.js';
const bidi=bidiFactory();
const COMMON=0x5a797979,INHERITED=0x5a696e68,UNKNOWN=0x5a7a7a7a;
const MAX_COMMANDS=250000,MAX_GLYPHS=40000,MAX_SHAPED_UNITS=500000,MAX_LINES=10001;
function lowerBound(values:readonly number[],target:number):number {let low=0,high=values.length;while(low<high){const mid=(low+high)>>>1;if(values[mid]<target)low=mid+1;else high=mid;}return low;}
export const TEXT_LAYOUT_POLICY='poster-text/1;HarfBuzz/15.0.0-checked;'+UNICODE_SEGMENTATION_VERSION+';bidi-js/1.0.3-U13-poster-scalar-L1-L2;linebreak/1.1.0-U13;tracking/cluster-liga-off;arc-trig/taylor17-split-pi/1';
interface Item {start:number;end:number;runIndex:number;style:InlineStyle;level:number;script:number}
interface FlatGlyph {gid:number;start:number;end:number;runIndex:number;fontId:string;sourceDigest:string;commands:OutlineCommand[];transform:Matrix;advanceX:number;advanceY:number}
interface FlatGroup {start:number;end:number;runIndex:number;glyphIndices:number[];logicalBounds:TextBounds}
interface FlatLine {start:number;end:number;glyphs:FlatGlyph[];groups:FlatGroup[];ascent:number;descent:number;height:number;bounds:TextBounds;ink:TextBounds;diagnostics:LayoutDiagnostic[]}
const rectangle=(x:number,y:number,width:number,height:number):OutlineCommand[]=>[{type:'M',values:[x,y]},{type:'L',values:[x+width,y]},{type:'L',values:[x+width,y+height]},{type:'L',values:[x,y+height]},{type:'Z',values:[]}];
export function createTextLayout(service:FontService) {
  const engineVersion=TEXT_LAYOUT_POLICY+';modules/'+service.identity;
  function layoutText({element,fonts}:{element:TextElementV4;fonts:ResolvedFontSet}):TextLayout {
    service.assertResolved(fonts);assertRichText(element);
    const text=element.text,boundaries=graphemeBoundaries(text),boundarySet=new Set(boundaries),embedding=scalarEmbeddingLevels(text);
    const identity={text,defaultStyle:element.defaultStyle,runs:element.runs,paragraph:element.paragraph,flow:element.flow,width:element.width,height:element.height,fonts:fonts.key,engineVersion};
    const inputDigest=digestBytes(new TextEncoder().encode(canonical(identity)));
    const paths=new Map<number,OutlineCommand[]>(),decorations:TextLayout['paths'][number][]=[],glyphs:TextLayout['glyphs'][number][]=[],groups:TextLayout['groups'][number][]=[],lines:TextLayout['lines'][number][]=[],diagnostics:LayoutDiagnostic[]=[];
    const access=new Map<string,ResolvedFontAccess>(),outlines=new Map<string,OutlineCommand[]>();
    let shapedUnits=0,outputCommands=0,measuredCommands=0;
    const fontFor=(id:string)=>{let font=access.get(id);if(!font){font=service.access(fonts,id);access.set(id,font);}return font;};
    const allRanges=element.runs.length?element.runs:[{start:0,end:0,style:element.defaultStyle}];
    const styleAt=(at:number)=>allRanges.find(run=>at>=run.start && at<run.end)?.style ?? allRanges.at(-1)!.style;
    const diagnostic=(code:LayoutDiagnostic['code'],start:number,end:number,message:string):LayoutDiagnostic=>({code,severity:'error',start,end,message});
    const getOutline=(font:ResolvedFontAccess,gid:number):OutlineCommand[]=>{
      const key=font.sourceDigest+':'+canonical(font.axes)+':'+gid;let commands=outlines.get(key);
      if(!commands){commands=font.outline(gid,MAX_COMMANDS) as OutlineCommand[];measuredCommands+=commands.length;if(measuredCommands>MAX_COMMANDS)throw new RangeError('文字布局的不同字形轮廓超过预算');outlines.set(key,commands);}return commands;
    };
    function items(start:number,end:number):Item[] {
      const cells:{start:number;end:number;runIndex:number;style:InlineStyle;level:number;script:number}[]=[];
      const levels=embedding.levels.slice(start,end),paragraphLevel=embedding.paragraphs.find(paragraph=>start>=paragraph.start && start<=paragraph.end)?.level??0;
      // UAX9 L1 is a line operation and must precede shaping itemization. The
      // dependency's reorder helper resets a sliced array using absolute offsets;
      // implement L1/L2 here so non-first lines and trailing spaces are correct.
      const trailing=new Set(['WS','S','B','LRI','RLI','FSI','PDI','BN','RLE','LRE','RLO','LRO','PDF']);
      for(let index=end-1;index>=start && trailing.has(bidi.getBidiCharTypeName(text[index]));index--)levels[index-start]=paragraphLevel;
      let runIndex=Math.max(0,element.runs.findIndex(run=>run.end>start));
      for(let i=lowerBound(boundaries,start);i<boundaries.length-1 && boundaries[i]<end;i++) {
        const from=boundaries[i],to=boundaries[i+1];if(from<start || to>end)continue;
        while(element.runs[runIndex] && element.runs[runIndex].end<=from)runIndex++;
        const style=element.runs[runIndex]?.style ?? element.defaultStyle;let script=COMMON;
        for(const c of text.slice(from,to)){const value=service.scriptOf(c.codePointAt(0)!);if(value!==COMMON && value!==INHERITED && value!==UNKNOWN){script=value;break;}}
        cells.push({start:from,end:to,runIndex,style,level:levels[from-start]??paragraphLevel,script});
      }
      // Common/inherited characters adopt a neighboring script within this line only.
      let previous=COMMON;
      for(const cell of cells){if(cell.script===COMMON)cell.script=previous;else previous=cell.script;}
      let following=COMMON;
      for(let i=cells.length-1;i>=0;i--){if(cells[i].script===COMMON)cells[i].script=following;else following=cells[i].script;}
      const result:Item[]=[];
      for(const cell of cells){const last=result.at(-1);if(last && last.runIndex===cell.runIndex && last.level===cell.level && last.script===cell.script && text.slice(last.end-1,last.end)!=='\t' && text.slice(cell.start,cell.end)!=='\t')last.end=cell.end;else result.push({...cell});}
      if(end>start){
        const order=Array.from({length:end-start},(_,i)=>start+i);let maximum=paragraphLevel,minimumOdd=Infinity;
        for(const level of levels){maximum=Math.max(maximum,level);if(level&1)minimumOdd=Math.min(minimumOdd,level);}
        for(let level=maximum;level>=minimumOdd;level--)for(let index=0;index<levels.length;index++)if(levels[index]>=level){const first=index;while(index+1<levels.length && levels[index+1]>=level)index++;for(let left=first,right=index;left<right;left++,right--){const value=order[left];order[left]=order[right];order[right]=value;}}
        const rank=new Map(order.map((at,i)=>[at,i]));const firstRank=(item:Item)=>{let first=Infinity;for(let i=item.start;i<item.end;i++)first=Math.min(first,rank.get(i)!);return first;};const ranks=new Map(result.map(item=>[item,firstRank(item)]));result.sort((a,b)=>ranks.get(a)!-ranks.get(b)!);
      }
      return result;
    }
    function shapeLine(start:number,end:number,measureOnly=false):FlatLine {
      shapedUnits+=end-start;if(shapedUnits>MAX_SHAPED_UNITS)throw new RangeError('换行排版超过计算预算');
      const result:FlatLine={start,end,glyphs:[],groups:[],ascent:0,descent:0,height:0,bounds:{x:0,y:0,width:0,height:0},ink:{x:0,y:0,width:0,height:0},diagnostics:[]};
      let pen=0,minimum=0,maximum=0,lastSpacing=0,commandCount=0;
      for(const item of items(start,end)) {
        const font=fontFor(item.style.fontId),scale=item.style.fontSize/font.upem,tab=text.slice(item.start,item.end)==='\t';
        result.ascent=Math.max(result.ascent,font.extents.ascender*scale);result.descent=Math.max(result.descent,-font.extents.descender*scale);result.height=Math.max(result.height,item.style.fontSize*element.paragraph.lineHeight);
        const shaped=font.shape(tab?' ':text.slice(item.start,item.end),item.level&1?'rtl':'ltr',item.script,item.style.letterSpacing!==0);
        if(result.glyphs.length+shaped.length>MAX_GLYPHS)throw new RangeError('文字字形数量超过预算');
        const snap=(cluster:number)=>{const at=item.start+cluster,index=lowerBound(boundaries,at);return boundaries[index]===at?at:boundaries[Math.max(0,index-1)];};
        const anchors=[...new Set([item.start,...shaped.map(g=>snap(g.cluster)),item.end])].sort((a,b)=>a-b);
        const ends=new Map(anchors.slice(0,-1).map((value,index)=>[value,anchors[index+1]]));
        let current:FlatGroup|null=null;
        for(const glyph of shaped) {
          const from=snap(glyph.cluster),to=ends.get(from)??item.end;
          if(!current || current.start!==from){if(current){pen+=item.style.letterSpacing;lastSpacing=item.style.letterSpacing;}current={start:from,end:to,runIndex:item.runIndex,glyphIndices:[],logicalBounds:{x:pen,y:-font.extents.ascender*scale,width:0,height:(font.extents.ascender-font.extents.descender)*scale}};result.groups.push(current);}
          const skew=item.style.italic && font.style!=='italic'?Math.tan(12*Math.PI/180):0;
          const matrix:Matrix=[scale,0,skew*scale,-scale,pen+glyph.xOffset*scale,-glyph.yOffset*scale];
          const commands=tab || measureOnly?[]:transformCommands(getOutline(font,glyph.gid),matrix);
          commandCount+=commands.length;if(commandCount>MAX_COMMANDS)throw new RangeError('单行文字轮廓超过预算');
          const index=result.glyphs.length;current.glyphIndices.push(index);
          const advanceX=glyph.xAdvance*scale*(tab?4:1),advanceY=glyph.yAdvance*scale;
          result.glyphs.push({gid:glyph.gid,start:from,end:to,runIndex:item.runIndex,fontId:item.style.fontId,sourceDigest:font.sourceDigest,commands,transform:matrix,advanceX,advanceY});
          pen+=advanceX;current.logicalBounds.width=pen-current.logicalBounds.x;minimum=Math.min(minimum,pen,current.logicalBounds.x);maximum=Math.max(maximum,pen,current.logicalBounds.x);
          if(glyph.gid===0 && !tab && !result.diagnostics.some(d=>d.start===from&&d.end===to))result.diagnostics.push(diagnostic('missing-glyph',from,to,'字体缺少字符：'+text.slice(from,to)));
        }
        if(current){pen+=item.style.letterSpacing;lastSpacing=item.style.letterSpacing;}
      }
      if(result.groups.length){pen-=lastSpacing;minimum=Math.min(minimum,pen);maximum=Math.max(maximum,pen);}
      if(!result.height){const style=styleAt(start),font=fontFor(style.fontId),scale=style.fontSize/font.upem;result.height=style.fontSize*element.paragraph.lineHeight;result.ascent=font.extents.ascender*scale;result.descent=-font.extents.descender*scale;}
      const ink=result.glyphs.flatMap(g=>g.commands.length?[outlineBounds(g.commands)]:[]);result.ink=unionBounds(ink);
      result.bounds=unionBounds([{x:minimum,y:-result.ascent,width:maximum-minimum,height:result.ascent+result.descent},...ink]);return result;
    }
    function appendPath(runIndex:number,commands:OutlineCommand[]):void {outputCommands+=commands.length;if(outputCommands>MAX_COMMANDS)throw new RangeError('文字输出路径超过预算');const values=paths.get(runIndex)??[];for(const command of commands)values.push(command);paths.set(runIndex,values);}
    // Decorations are separate fill operations: a font may use the opposite
    // contour winding, so merging a rectangle could cut holes in its glyphs.
    function appendDecoration(runIndex:number,commands:OutlineCommand[]):void {outputCommands+=commands.length;if(outputCommands>MAX_COMMANDS)throw new RangeError('文字输出路径超过预算');decorations.push({runIndex,commands});}
    function appendLine(line:FlatLine,matrix:Matrix):void {
      const offset=glyphs.length;
      for(const glyph of line.glyphs){const commands=transformCommands(glyph.commands,matrix);appendPath(glyph.runIndex,commands);const a=glyph.transform,b=matrix;glyphs.push({gid:glyph.gid,start:glyph.start,end:glyph.end,runIndex:glyph.runIndex,fontId:glyph.fontId,sourceDigest:glyph.sourceDigest,advanceX:glyph.advanceX,advanceY:glyph.advanceY,transform:[b[0]*a[0]+b[2]*a[1],b[1]*a[0]+b[3]*a[1],b[0]*a[2]+b[2]*a[3],b[1]*a[2]+b[3]*a[3],b[0]*a[4]+b[2]*a[5]+b[4],b[1]*a[4]+b[3]*a[5]+b[5]]});}
      for(const group of line.groups){groups.push({...group,glyphIndices:group.glyphIndices.map(i=>i+offset),logicalBounds:transformBounds(group.logicalBounds,matrix)});const style=element.runs[group.runIndex].style,thickness=Math.max(1,style.fontSize/18),width=group.logicalBounds.width;if(style.underline)appendDecoration(group.runIndex,transformCommands(rectangle(group.logicalBounds.x,style.fontSize*0.1,width,thickness),matrix));if(style.strikethrough)appendDecoration(group.runIndex,transformCommands(rectangle(group.logicalBounds.x,-style.fontSize*0.3,width,thickness),matrix));}
      diagnostics.push(...line.diagnostics);
    }
    const hardBreak=/\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/g;
    if(element.flow.kind==='arc') {
      const match=hardBreak.exec(text);
      if(match)diagnostics.push(diagnostic('arc-newline',match.index,match.index+match[0].length,'沿弧线文字仅支持一行，请移除换行或改为文本框'));
      else {
        const line=shapeLine(0,text.length),flow=element.flow,capacity=Math.abs(flow.sweepAngle)*flow.radius,sign=Math.sign(flow.sweepAngle),shift=element.paragraph.align==='center'?(capacity-line.bounds.width)/2:element.paragraph.align==='right'?capacity-line.bounds.width:0;
        if(line.bounds.width>capacity+1e-7)diagnostics.push(diagnostic('arc-overflow',0,text.length,'文字超过可用弧长'));
        for(const group of line.groups){const center=group.logicalBounds.x+group.logicalBounds.width/2,angle=flow.startAngle+sign*(shift+center-line.bounds.x)/flow.radius,tangent=angle+sign*Math.PI/2,[s,c]=deterministicSinCos(tangent),[radialSin,radialCos]=deterministicSinCos(angle);const matrix:Matrix=[c,s,-s,c,flow.center[0]+flow.radius*radialCos-c*center,flow.center[1]+flow.radius*radialSin-s*center];const subset:FlatLine={...line,glyphs:group.glyphIndices.map(i=>line.glyphs[i]),groups:[{...group,glyphIndices:group.glyphIndices.map((_,i)=>i)}],diagnostics:[]};appendLine(subset,matrix);}
        diagnostics.push(...line.diagnostics);lines.push({start:0,end:text.length,baseline:0,logicalBounds:unionBounds(groups.map(g=>g.logicalBounds))});
      }
    } else {
      const paragraphs:{start:number;end:number}[]=[];let start=0,match:RegExpExecArray|null;
      while((match=hardBreak.exec(text))){paragraphs.push({start,end:match.index});start=match.index+match[0].length;}paragraphs.push({start,end:text.length});
      const shapedLines:FlatLine[]=[];
      for(const paragraph of paragraphs){
        if(paragraph.start===paragraph.end){shapedLines.push(shapeLine(paragraph.start,paragraph.end));continue;}
        const allowed=new Set<number>(),breaker=new LineBreaker(text.slice(paragraph.start,paragraph.end));let next:ReturnType<LineBreaker['nextBreak']>;
        while((next=breaker.nextBreak()))if(boundarySet.has(paragraph.start+next.position))allowed.add(paragraph.start+next.position);
        // Shape the paragraph once for width estimates. Each chosen line is then
        // shaped with its own context and real outlines; never reshape the entire
        // remaining paragraph for every line of a long text box.
        const estimate=shapeLine(paragraph.start,paragraph.end,true),logicalGroups=[...estimate.groups].sort((a,b)=>a.start-b.start);
        let from=paragraph.start,groupIndex=0;
        while(from<paragraph.end){
          if(shapedLines.length>=MAX_LINES)throw new RangeError('文字行数超过预算');
          let estimated=from,total=0,lastAllowed=from;
          while(groupIndex<logicalGroups.length && logicalGroups[groupIndex].end<=from)groupIndex++;
          for(let index=groupIndex;index<logicalGroups.length;index++){const group=logicalGroups[index],style=element.runs[group.runIndex].style;const width=Math.abs(group.logicalBounds.width)*(group.end-Math.max(from,group.start))/(group.end-group.start);if(index>groupIndex)total+=element.runs[logicalGroups[index-1].runIndex].style.letterSpacing;total+=width;if(total>element.width)break;estimated=group.end;if(allowed.has(estimated))lastAllowed=estimated;}
          let to=estimated===paragraph.end?estimated:lastAllowed>from?lastAllowed:estimated;
          const firstIndex=lowerBound(boundaries,from)+1,first=boundaries[firstIndex];
          if(to<=from)to=first;
          let line=shapeLine(from,to);
          while(line.bounds.width>element.width && to>first){let previous=lowerBound(boundaries,to)-1,word=-1;for(let i=previous;i>=firstIndex;i--)if(allowed.has(boundaries[i])){word=i;break;}to=boundaries[word>=0?word:previous];line=shapeLine(from,to);}
          shapedLines.push(line);from=to;
        }
      }
      const height=shapedLines.reduce((sum,line)=>sum+line.height,0);let y=element.paragraph.verticalAlign==='middle'?(element.height-height)/2:element.paragraph.verticalAlign==='bottom'?element.height-height:0;
      for(const line of shapedLines){const align=element.paragraph.align==='center'?(element.width-line.bounds.width)/2:element.paragraph.align==='right'?element.width-line.bounds.width:0,x=align-line.bounds.x,baseline=y+(line.height-line.ascent-line.descent)/2+line.ascent;appendLine(line,[1,0,0,1,x,baseline]);lines.push({start:line.start,end:line.end,baseline,logicalBounds:{x:align,y,width:line.bounds.width,height:line.height}});y+=line.height;}
    }
    if(glyphs.length>MAX_GLYPHS)throw new RangeError('文字字形数量超过预算');
    const allPaths=[...paths].sort(([a],[b])=>a-b).map(([runIndex,commands])=>({runIndex,commands:commands as readonly OutlineCommand[]})).concat(decorations),inkBounds=unionBounds(allPaths.filter(path=>path.commands.length).map(path=>outlineBounds(path.commands))),logicalBounds=unionBounds(lines.map(line=>line.logicalBounds));
    const combined=allPaths.length?unionBounds([inkBounds,logicalBounds]):logicalBounds;
    if(combined.x < -1e-7 || combined.x+combined.width>element.width+1e-7)diagnostics.push(diagnostic('overflow-horizontal',0,text.length,'文字超出文本框左右边界'));
    if(combined.y < -1e-7 || combined.y+combined.height>element.height+1e-7)diagnostics.push(diagnostic('overflow-vertical',0,text.length,'文字超出文本框上下边界'));
    return freezeOwned({engineVersion,inputDigest,paths:allPaths,glyphs,groups,lines,logicalBounds,inkBounds,diagnostics});
  }
  return {engineVersion,layoutText};
}
