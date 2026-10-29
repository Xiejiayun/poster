/** Bounded, deterministic container admission. Native shaping still validates used tables/glyphs. */
export const FONT_EMBEDDING_POLICY = 'poster-font-embedding/1';
export const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
export const MAX_SFNT_BYTES = 16 * 1024 * 1024;
export interface FontInspection {
  family: string; postscriptName: string; weight: number; style: 'normal'|'italic';
  fsType: number; upem: number; glyphCount: number;
  axes: Readonly<Record<string, { min: number; default: number; max: number }>>;
  format: 'ttf'|'otf';
}
type Table = { offset: number; length: number; checksum: number };
function invalid(message: string): never { throw new Error('字体格式无效：' + message); }
function safeRange(offset: number, length: number, total: number, label: string): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > total || length > total-offset) invalid(label + '越过数据边界');
}
export function sourceFontFormat(bytes: Uint8Array): 'ttf'|'otf'|'woff2' {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes.length > MAX_SOURCE_BYTES) invalid('文件须为1–4 MiB以内的单字体文件');
  const magic = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0);
  if (magic === 0x00010000 || magic === 0x74727565) return 'ttf';
  if (magic === 0x4f54544f) return 'otf';
  if (magic === 0x774f4632) return 'woff2';
  if (magic === 0x74746366) invalid('暂不支持TTC/OTC字体集合，请选择单一字体文件');
  invalid('仅支持TTF、OTF和WOFF2');
}
export function inspectWoff2Header(bytes: Uint8Array): number {
  if (bytes.length < 48) invalid('WOFF2头部截断');
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), flavor = view.getUint32(4);
  if (![0x00010000,0x74727565,0x4f54544f].includes(flavor)) invalid('WOFF2必须封装单一TTF/OTF');
  if (view.getUint32(8) !== bytes.length || view.getUint16(14) !== 0) invalid('WOFF2长度或保留字段不符');
  const count = view.getUint16(12), decoded = view.getUint32(16), compressed = view.getUint32(20);
  if (count < 1 || count > 128 || decoded < 12 + count*16 || decoded > MAX_SFNT_BYTES || compressed < 1 || compressed > bytes.length-48) invalid('WOFF2表数量或解码尺寸超出预算');
  const metadataOffset=view.getUint32(28), metadataLength=view.getUint32(32), metadataOriginal=view.getUint32(36), privateOffset=view.getUint32(40), privateLength=view.getUint32(44);
  if ((metadataOffset===0) !== (metadataLength===0) || (metadataOffset===0) !== (metadataOriginal===0) || (privateOffset===0) !== (privateLength===0)) invalid('WOFF2辅助数据长度无效');
  if (metadataOffset) { if(metadataOffset<48 || metadataOriginal>MAX_SFNT_BYTES) invalid('WOFF2元数据预算无效');safeRange(metadataOffset,metadataLength,bytes.length,'WOFF2元数据'); }
  if (privateOffset) { if(privateOffset<48) invalid('WOFF2私有数据偏移无效');safeRange(privateOffset,privateLength,bytes.length,'WOFF2私有数据'); }
  if (metadataOffset && privateOffset && metadataOffset < privateOffset+privateLength && privateOffset < metadataOffset+metadataLength) invalid('WOFF2辅助区重叠');
  return decoded;
}
function checksum(bytes: Uint8Array, zeroAt = -1): number {
  let sum = 0;
  for (let offset=0;offset<bytes.length;offset+=4) {
    let word=0;
    for(let i=0;i<4;i++) word=(word*256+(offset+i<bytes.length && !(zeroAt>=0 && offset+i>=zeroAt && offset+i<zeroAt+4) ? bytes[offset+i] : 0))>>>0;
    sum=(sum+word)>>>0;
  }
  return sum;
}
function inspectGlyf(view: DataView, tables: Map<string,Table>, count: number, head: Table): void {
  const glyf=tables.get('glyf'),loca=tables.get('loca');
  if (!glyf || !loca) invalid('TrueType轮廓缺少glyf/loca');
  const format=view.getInt16(head.offset+50); if(format!==0 && format!==1) invalid('loca格式无效');
  const word=format===0?2:4; if(loca.length<(count+1)*word) invalid('loca截断');
  const offsets=Array.from({length:count+1},(_,i)=>format===0?view.getUint16(loca.offset+i*2)*2:view.getUint32(loca.offset+i*4));
  const children:number[][]=Array.from({length:count},()=>[]);
  for(let gid=0;gid<count;gid++) {
    const start=offsets[gid],end=offsets[gid+1];
    if(start>end || end>glyf.length) invalid('loca轮廓偏移无效');
    if(start===end) continue;
    if(end-start<10) invalid('glyf头部截断');
    const base=glyf.offset+start,limit=glyf.offset+end,contours=view.getInt16(base);let at=base+10;
    const need=(length:number)=>safeRange(at,length,limit,'glyf');
    if(contours>=0) {
      need(contours*2+2);let last=-1;
      for(let i=0;i<contours;i++){const endpoint=view.getUint16(at);at+=2;if(endpoint<=last) invalid('glyf轮廓端点无效');last=endpoint;}
      const points=last+1,instructions=view.getUint16(at);at+=2;need(instructions);at+=instructions;
      let n=0,xBytes=0,yBytes=0;
      while(n<points) {
        need(1);const flags=view.getUint8(at++);if(flags&0x80) invalid('glyf简单点保留标志无效');
        let repeat=1;if(flags&8){need(1);repeat+=view.getUint8(at++);}
        if(n+repeat>points) invalid('glyf重复标志超出点数量');
        xBytes+=repeat*((flags&2)?1:((flags&16)?0:2));yBytes+=repeat*((flags&4)?1:((flags&32)?0:2));n+=repeat;
      }
      need(xBytes+yBytes);
    } else if(contours===-1) {
      let flags=0,components=0;
      do {
        need(4);flags=view.getUint16(at);const child=view.getUint16(at+2);at+=4;
        if(child>=count || ++components>256 || (flags&~0x1fef)!==0) invalid('复合字形标志/引用无效或超限');
        if(((flags&8)?1:0)+((flags&64)?1:0)+((flags&128)?1:0)>1 || (flags&0x1800)===0x1800) invalid('复合字形变换标志冲突');
        children[gid].push(child);const length=(flags&1?4:2)+(flags&8?2:flags&64?4:flags&128?8:0);need(length);at+=length;
      } while(flags&32);
      if(flags&256){need(2);const instructions=view.getUint16(at);at+=2;need(instructions);}
    } else invalid('不支持的glyf轮廓类型');
  }
  const state=new Uint8Array(count),depths=new Uint8Array(count);
  const visit=(gid:number,ancestors:number):number=>{
    if(ancestors>64 || state[gid]===1) invalid('复合字形存在循环或超过64层深度');
    if(state[gid]===2) return depths[gid];
    state[gid]=1;let depth=0;
    for(const child of children[gid]) depth=Math.max(depth,visit(child,ancestors+1)+1);
    if(depth>64) invalid('复合字形超过64层深度');
    state[gid]=2;depths[gid]=depth;return depth;
  };
  for(let gid=0;gid<count;gid++) visit(gid,0);
}
function inspectCff(bytes:Uint8Array,table:Table,version:1|2):void {
  const view=new DataView(bytes.buffer,bytes.byteOffset+table.offset,table.length),minimum=version===1?4:5;
  if(table.length<minimum || view.getUint8(0)!==version || view.getUint8(1)!==0)invalid('CFF版本或头部无效');
  const header=view.getUint8(2);if(header<minimum || header>table.length)invalid('CFF头部尺寸无效');
  // INDEX offsets are relative to the byte before their data, not the table.
  // Validate these outer containers here; native drawing checks used charstrings.
  function index(at:number):{end:number;count:number} {
    const countSize=version===1?2:4;safeRange(at,countSize,table.length,'CFF INDEX');
    const count=version===1?view.getUint16(at):view.getUint32(at);at+=countSize;
    if(!count)return {end:at,count};
    safeRange(at,1,table.length,'CFF INDEX');const size=view.getUint8(at++);
    if(size<1 || size>4)invalid('CFF INDEX偏移尺寸无效');
    safeRange(at,(count+1)*size,table.length,'CFF INDEX偏移');
    let previous=0;
    for(let i=0;i<=count;i++){let offset=0;for(let j=0;j<size;j++)offset=offset*256+view.getUint8(at+i*size+j);if((i===0 && offset!==1) || offset<previous)invalid('CFF INDEX偏移顺序无效');previous=offset;}
    const data=at+(count+1)*size;safeRange(data,previous-1,table.length,'CFF INDEX数据');return {end:data+previous-1,count};
  }
  if(version===1){
    const offsetSize=view.getUint8(3);if(offsetSize<1 || offsetSize>4)invalid('CFF头部偏移尺寸无效');
    const names=index(header),top=index(names.end);if(names.count!==1 || top.count!==1)invalid('CFF必须包含单一字体字典');
    const strings=index(top.end);index(strings.end);
  } else {
    const length=view.getUint16(3);if(!length)invalid('CFF2顶层字典不能为空');safeRange(header,length,table.length,'CFF2顶层字典');index(header+length);
  }
}
function inspectUnicodeCmap(view:DataView,table:Table,offset:number,format:number,glyphCount:number):void {
  const base=table.offset+offset;
  safeRange(offset,format===4?4:8,table.length,'cmap子表');
  const length=format===4?view.getUint16(base+2):view.getUint32(base+4);
  safeRange(offset,length,table.length,'cmap子表');
  if(length<16)invalid('cmap子表头部截断');
  if(format===4){
    const countX2=view.getUint16(base+6),count=countX2/2;
    if(!countX2 || countX2%2 || 16+count*8>length)invalid('cmap分段目录无效');
    const endCodes=base+14,startCodes=endCodes+count*2+2,deltas=startCodes+count*2,ranges=deltas+count*2;
    if(view.getUint16(endCodes+count*2)!==0)invalid('cmap保留字段无效');
    let previous=-1;
    for(let i=0;i<count;i++){
      const start=view.getUint16(startCodes+i*2),end=view.getUint16(endCodes+i*2),delta=view.getInt16(deltas+i*2),range=view.getUint16(ranges+i*2);
      if(start>end || start<=previous || range%2)invalid('cmap分段顺序或偏移无效');previous=end;
      if(range){const from=ranges+i*2+range;if(from<ranges+count*2)invalid('cmap字形数据覆盖目录');safeRange(from-base,(end-start+1)*2,length,'cmap字形数据');}
      for(let code=start;code<=end;code++){const raw=range?view.getUint16(ranges+i*2+range+(code-start)*2):code,gid=range&&raw===0?0:(raw+delta)&0xffff;if(gid>=glyphCount)invalid('cmap引用不存在的字形');}
    }
    if(previous!==0xffff)invalid('cmap缺少终止分段');
  } else {
    if(view.getUint16(base+2)!==0)invalid('cmap保留字段无效');
    const count=view.getUint32(base+12);if(!count || count>(length-16)/12)invalid('cmap分组目录无效');
    let previous=-1;
    for(let i=0;i<count;i++){const at=base+16+i*12,start=view.getUint32(at),end=view.getUint32(at+4),gid=view.getUint32(at+8);if(start>end || start<=previous || end>0x10ffff || gid+(format===12?end-start:0)>=glyphCount)invalid('cmap分组范围或字形无效');previous=end;}
  }
}
function namesFromTable(bytes:Uint8Array,table:Table):{family:string;postscriptName:string} {
  const view=new DataView(bytes.buffer,bytes.byteOffset+table.offset,table.length);
  if(table.length<6) invalid('name头部截断');
  const format=view.getUint16(0),count=view.getUint16(2),strings=view.getUint16(4);
  if((format!==0 && format!==1) || count>4096 || 6+count*12>table.length || strings<6+count*12) invalid('name目录无效');
  if(format===1){const at=6+count*12;safeRange(at,2,table.length,'name语言表');const n=view.getUint16(at);safeRange(at+2,n*4,table.length,'name语言表');if(strings<at+2+n*4) invalid('name字符串覆盖语言表');for(let i=0;i<n;i++)safeRange(strings+view.getUint16(at+4+i*4),view.getUint16(at+2+i*4),table.length,'name语言字符串');}
  const candidates:{id:number;value:string;score:number}[]=[];
  for(let i=0;i<count;i++) {
    const at=6+i*12,platform=view.getUint16(at),encoding=view.getUint16(at+2),language=view.getUint16(at+4),id=view.getUint16(at+6),length=view.getUint16(at+8),offset=view.getUint16(at+10);
    safeRange(strings+offset,length,table.length,'name字符串');
    if(![1,6,16].includes(id)) continue;
    const data=bytes.subarray(table.offset+strings+offset,table.offset+strings+offset+length);let value='';
    if(platform===0 || (platform===3 && [0,1,10].includes(encoding))) {
      if(length%2) invalid('name UTF-16长度无效');
      // Only names up to 128 UTF-16 units are usable. Repeated oversized records
      // must not repeatedly decode a shared 64 KiB string before being discarded.
      if(length>256)continue;
      for(let j=0;j<data.length;j+=2) value+=String.fromCharCode(data[j]*256+data[j+1]);
      if(!value.isWellFormed()) invalid('name Unicode无效');
    } else if(platform===1 && encoding===0 && length<=128 && data.every(c=>c>=32 && c<127)) value=String.fromCharCode(...data);
    else continue;
    if(!value.length || value.length>128 || /[\u0000-\u001f\u007f]/.test(value)) continue;
    candidates.push({id,value,score:(platform===3 && language===0x409?4:platform===0?3:platform===3?2:1)});
  }
  const choose=(ids:number[])=>{for(const id of ids){const list=candidates.filter(c=>c.id===id).sort((a,b)=>b.score-a.score);if(list.length)return list[0].value;}invalid('缺少可读的字体名称');};
  return {family:choose([16,1]),postscriptName:choose([6])};
}
export function inspectSfnt(bytes:Uint8Array):FontInspection {
  if(bytes.length<12 || bytes.length>MAX_SFNT_BYTES) invalid('SFNT尺寸超出预算');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),magic=view.getUint32(0),count=view.getUint16(4),end=12+count*16;
  if(![0x00010000,0x74727565,0x4f54544f].includes(magic) || count<1 || count>128 || end>bytes.length) invalid('SFNT头部/表数量无效');
  const tables=new Map<string,Table>(),ranges:Table[]=[];let previous=-1;
  for(let i=0;i<count;i++) {
    const at=12+i*16,tagNumber=view.getUint32(at),tag=String.fromCharCode(...bytes.subarray(at,at+4)),entry={checksum:view.getUint32(at+4),offset:view.getUint32(at+8),length:view.getUint32(at+12)};
    if(tagNumber<=previous || entry.offset<end || entry.offset%4) invalid('表目录须排序、唯一且四字节对齐');previous=tagNumber;
    safeRange(entry.offset,entry.length,bytes.length,tag);
    const data=bytes.subarray(entry.offset,entry.offset+entry.length);
    if(checksum(data,tag==='head'?8:-1)!==entry.checksum) invalid(tag+'校验和不符');
    tables.set(tag,entry);if(entry.length)ranges.push(entry);
  }
  ranges.sort((a,b)=>a.offset-b.offset);for(let i=1;i<ranges.length;i++)if(ranges[i].offset<ranges[i-1].offset+ranges[i-1].length)invalid('SFNT表重叠');
  for(const tag of ['COLR','CPAL','SVG ','sbix','CBDT','CBLC','EBDT','EBLC','EBSC','bdat','bloc']) if(tables.has(tag)) invalid('暂不支持彩色/位图字体表 '+tag);
  const required=(tag:string,min:number)=>{const table=tables.get(tag);if(!table || table.length<min)invalid(tag+'缺失或截断');return table;};
  const head=required('head',54),maxp=required('maxp',6),hhea=required('hhea',36),hmtx=required('hmtx',4),os2=required('OS/2',78),cmap=required('cmap',4),name=required('name',6);
  if(view.getUint32(head.offset+12)!==0x5f0f3cf5 || view.getUint16(head.offset+52)!==0) invalid('head魔数/字形格式无效');
  const upem=view.getUint16(head.offset+18),glyphCount=view.getUint16(maxp.offset+4),metrics=view.getUint16(hhea.offset+34);
  if(upem<16 || upem>16384 || !glyphCount || !metrics || metrics>glyphCount || hmtx.length<metrics*4+(glyphCount-metrics)*2) invalid('字体度量数量/尺寸无效');
  const fsType=view.getUint16(os2.offset+8);
  if((fsType&~0x108)!==0) throw new Error('字体嵌入权限不允许编辑：仅接受可安装或可编辑嵌入的完整字体');
  if(magic===0x4f54544f) {if(tables.has('CFF ')===tables.has('CFF2'))invalid('OTF必须包含一种CFF轮廓');const cff=tables.get('CFF ');inspectCff(bytes,cff??tables.get('CFF2')!,cff?1:2);}
  else inspectGlyf(view,tables,glyphCount,head);
  const cmapCount=view.getUint16(cmap.offset+2);if(view.getUint16(cmap.offset)!==0 || !cmapCount || cmapCount>128 || 4+cmapCount*8>cmap.length)invalid('cmap目录无效');
  let unicodeCmap=false;
  const checkedCmaps=new Set<number>();
  for(let i=0;i<cmapCount;i++){const at=cmap.offset+4+i*8,p=view.getUint16(at),enc=view.getUint16(at+2),offset=view.getUint32(at+4);safeRange(offset,2,cmap.length,'cmap子表');if(offset<4+cmapCount*8)invalid('cmap子表覆盖目录');const fmt=view.getUint16(cmap.offset+offset);if((p===0 || (p===3 && [1,10].includes(enc))) && [4,12,13].includes(fmt)){if(!checkedCmaps.has(offset)){inspectUnicodeCmap(view,cmap,offset,fmt,glyphCount);checkedCmaps.add(offset);}unicodeCmap=true;}}
  if(!unicodeCmap)invalid('缺少受支持的Unicode字形映射');
  const axes:Record<string,{min:number;default:number;max:number}>={},fvar=tables.get('fvar');
  if(fvar){
    if(fvar.length<16 || view.getUint32(fvar.offset)!==0x00010000)invalid('fvar头部无效');
    const offset=view.getUint16(fvar.offset+4),n=view.getUint16(fvar.offset+8),size=view.getUint16(fvar.offset+10),instances=view.getUint16(fvar.offset+12),instanceSize=view.getUint16(fvar.offset+14);
    if(offset<16 || n<1 || n>16 || size!==20 || instances>4096 || ![4+n*4,6+n*4].includes(instanceSize))invalid('fvar目录无效或超出预算');
    safeRange(offset,n*size+instances*instanceSize,fvar.length,'fvar数据');
    for(let i=0;i<n;i++){const at=fvar.offset+offset+i*size,tag=String.fromCharCode(...bytes.subarray(at,at+4)),min=view.getInt32(at+4)/65536,def=view.getInt32(at+8)/65536,max=view.getInt32(at+12)/65536;if(!/^[\x20-\x7e]{4}$/.test(tag) || Object.hasOwn(axes,tag) || min>def || def>max)invalid('字体变量轴无效');axes[tag]={min,default:def,max};}
  }
  const weight=axes.wght?.default ?? view.getUint16(os2.offset+4),selection=view.getUint16(os2.offset+62),italic=(axes.ital?.default ?? ((selection&1)?1:0))!==0 || (axes.slnt?.default ?? 0)!==0;
  if(!Number.isInteger(weight) || weight<1 || weight>1000) invalid('默认字重不是1–1000的整数');
  return {...namesFromTable(bytes,name),weight,style:italic?'italic':'normal',fsType,upem,glyphCount,axes,format:magic===0x4f54544f?'otf':'ttf'};
}
