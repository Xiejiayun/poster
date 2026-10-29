import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { unzlibSync } from 'fflate';

interface PhotoResult {
  error?: string; pdf?: string; reference?: string; peak: number; used: number;
  canvasSizes: number[][]; encodingSizes: number[][]; released: boolean; yields: number; scratchAfter: number; sourceDimensions: number[];
  sourcePixels?: number[];
  encodingEvents: string[]; copyBackingPixels?: number; contextSizes: number[][];
}
interface PhotoOptions {
  alpha?: boolean; quality?: number; fit?: 'cover' | 'contain'; mask?: 'rect' | 'ellipse' | 'rounded' | 'diamond' | 'triangle' | 'star';
  failure?: 'readback' | 'encode' | 'budget' | 'oversized' | 'arraybuffer'; cancelAfter?: number; opacity?: number; abortDuringEncode?: boolean;
  matrix?: [number, number, number, number, number, number]; flat?: boolean;
  fixture?: string; sourceSize?: [number, number];
  crop?: { x: number; y: number; width: number; height: number };
}
// Tiny JPEG fixtures generated with Pillow: grayscale, CMYK, and EXIF orientation 6.
const JPEG_FIXTURES = {
  "gray": "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAAMABABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APL/ANmT4N/8en+if3f4a+i/2rfjDc/s9fC/Tvhh8P727sviD48t2Fvf6fdRRz6JpySIJbkjmVHmHmQwsqrgieRJFeBQ3d/syeF9G/0T/Rv7tfnp4M8ba18e/ihqvxc+IC2kmu+IriOa4FpAIYIkSNIooY05ISOKOOMFizkIC7MxZj//2Q==",
  "cmyk": "data:image/jpeg;base64,/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwADAgICAgIDAgICAwMDAwQGBAQEBAQIBgYFBgkICgoJCAkJCgwPDAoLDgsJCQ0RDQ4PEBAREAoMEhMSEBMPEBAQ/8AAFAgADAAQBEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwD039pv4yf8ff8Apf8Ae/iry/8AZk+Df/Hp/on93+Gvtn/he3/T5/49X6B186/sp/B62/aF+KGo/E/4gWVpe/D7wHcKbiw1C1lkg1vUXjcxWwPETpCfLmmVmbIMEbxsk7Ffov8Aat+MNz+z18L9O+GHw/vbuy+IPjy3YW9/p91FHPomnJIgluSOZUeYeZDCyquCJ5EkV4FDH/C9v+nz/wAeorg/2m/FGs/6X/pP96u7/Zk8L6N/on+jf3a+Ff8AhL9d/wCfr+dFfoX4z8E6L8BPhfpXwj+H7XceheHbeSG3N3OZp5XeR5ZZpH4BeSWSSQhQqAuQiqoVR+engzxtrXx7+KGq/Fz4gLaSa74iuI5rgWkAhgiRI0iihjTkhI4o44wWLOQgLszFmJ/wl+u/8/X86K//2Q==",
  "exif": "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAMAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCPxbf/AH/m9aKwfFk0nz80V81gPDDBexWx+w+FPhTgf9XKW39JH//Z"
} as const;
const browserCode = `
import { appendPdfPhoto } from './packages/view-poster/src/pdf-photo.ts';
import { createPdfWriter, DEFAULT_PDF_WRITER_LIMITS } from './packages/view-poster/src/pdf-writer.ts';
import { createPdfWorkBudget } from './packages/view-poster/src/pdf-budget.ts';
import { resourceUsage } from './packages/view-poster/src/page-resources.ts';
window.pdfPhotoTest = async (options = {}) => {
  let source = document.createElement('canvas'); let sourceWidth=options.sourceSize?.[0]??900,sourceHeight=options.sourceSize?.[1]??700;
  source.width = sourceWidth; source.height = sourceHeight;
  const sc = source.getContext('2d');
  let g = sc.createLinearGradient(0,0,sourceWidth,sourceHeight); g.addColorStop(0,'#e53f24'); g.addColorStop(.4,'#16b6b0'); g.addColorStop(1,'#2b38c2'); sc.fillStyle=g; sc.fillRect(0,0,sourceWidth,sourceHeight);
  if(!options.flat)for(let y=0;y<sourceHeight;y+=23) for(let x=0;x<sourceWidth;x+=29) {sc.fillStyle='rgba('+((x*13+y*3)%256)+','+((x*7+y*11)%256)+','+((x+y*17)%256)+',.23)';sc.fillRect(x,y,17,13);}
  if(options.flat){sc.fillStyle='#267db3';sc.fillRect(0,0,sourceWidth,sourceHeight);}
  if(options.alpha){sc.clearRect(610,170,140,110);sc.clearRect(400,430,200,90);sc.fillStyle='rgba(200,20,110,.4)';sc.fillRect(400,430,200,90);}
  if(options.fixture){const image=new Image();image.src=options.fixture;await image.decode();source.width=source.height=0;source=image;sourceWidth=image.naturalWidth;sourceHeight=image.naturalHeight;}
  let sourcePixels;
  if(options.fixture){const native=document.createElement('canvas');native.width=sourceWidth;native.height=sourceHeight;const nc=native.getContext('2d');nc.drawImage(source,0,0);sourcePixels=Array.from(nc.getImageData(0,0,sourceWidth,sourceHeight).data);native.width=native.height=0;}
  const crop = options.crop ?? {x:0,y:0,width:1,height:1};
  const element={type:'image',width:277,height:183,fit:options.fit??'cover',crop,mask:options.mask??'rect'};
  const ref = document.createElement('canvas'); ref.width=640;ref.height=480; const ctx=ref.getContext('2d');ctx.scale(2,2);
  ctx.fillStyle='#ded9b8';ctx.fillRect(0,0,320,240);ctx.translate(20.25,24.75);ctx.globalAlpha=options.opacity??.7;
  if(options.matrix)ctx.transform(...options.matrix);
  ctx.beginPath();
  if(element.mask==='ellipse')ctx.ellipse(138.5,91.5,138.5,91.5,0,0,Math.PI*2);
  else if(element.mask==='rounded')ctx.roundRect(0,0,277,183,183*.12);
  else if(['triangle','diamond','star'].includes(element.mask)){
    let points=element.mask==='triangle'?[[138.5,0],[277,183],[0,183]]:element.mask==='diamond'?[[138.5,0],[277,91.5],[138.5,183],[0,91.5]]:Array.from({length:10},(_,i)=>{const a=-Math.PI/2+i*Math.PI/5,r=i%2?.22:.5;return[138.5+Math.cos(a)*277*r,91.5+Math.sin(a)*183*r]});
    points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));
  } else ctx.rect(0,0,277,183);
  ctx.closePath();ctx.clip();
  if(element.fit==='contain'){const s=Math.min(277/sourceWidth,183/sourceHeight);ctx.drawImage(source,(277-sourceWidth*s)/2,(183-sourceHeight*s)/2,sourceWidth*s,sourceHeight*s);}
  else if(element.mask==='rect')ctx.drawImage(source,crop.x*sourceWidth,crop.y*sourceHeight,crop.width*sourceWidth,crop.height*sourceHeight,0,0,277,183);
  else {const s=277/(crop.width*sourceWidth);ctx.drawImage(source,-crop.x*sourceWidth*s,-crop.y*sourceHeight*s,sourceWidth*s,sourceHeight*s);}
  const reference=ref.toDataURL('image/png').split(',')[1];
  const originalCreate=document.createElement.bind(document),created=[],sizes=[],encodingSizes=[],encodingEvents=[],contextSizes=[];
  let injected=false,copyBackingPixels;
  document.createElement=function(name,...args){const result=originalCreate(name,...args);if(name==='canvas'){
    created.push(result);const originalContext=result.getContext.bind(result);
    result.getContext=function(...args){const c=originalContext(...args);if(c&&args[0]==='2d'){contextSizes.push([result.width,result.height]);const originalRead=c.getImageData.bind(c);c.getImageData=function(...a){sizes.push([result.width,result.height]);if(options.failure==='readback')throw new Error('injected readback');return originalRead(...a);};}return c;};
    const originalBlob=result.toBlob.bind(result);result.toBlob=(callback,...args)=>{
      encodingSizes.push([result.width,result.height]);if(options.failure==='encode'){callback(null);return;}
      originalBlob(blob=>{encodingEvents.push('encoded');if(blob){
        if(options.failure==='oversized')Object.defineProperty(blob,'size',{value:16*1024*1024+1});
        const originalBuffer=blob.arrayBuffer.bind(blob);blob.arrayBuffer=async()=>{encodingEvents.push('copy');copyBackingPixels=created.reduce((sum,c)=>sum+c.width*c.height,0);if(options.failure==='arraybuffer')throw new Error('injected arraybuffer');return originalBuffer();};
      }setTimeout(()=>{if(options.abortDuringEncode)controller.abort();encodingEvents.push('delivered');callback(blob);},0);},...args);
    };
  }return result;};
  const ledger=createPdfWorkBudget(),budget={get usedBytes(){return ledger.usedBytes},get peakBytes(){return ledger.peakBytes},reserve(kind,bytes){if(options.failure==='budget'&&kind==='codec'&&!injected){injected=true;throw new Error('injected budget');}return ledger.reserve(kind,bytes)}};
  const writer=createPdfWriter(DEFAULT_PDF_WRITER_LIMITS,budget,async()=>{await new Promise(r=>setTimeout(r,0));});
  const controller=new AbortController();let yields=0,file;
  const control={budget,signal:controller.signal,async yieldToEvents(){if(++yields===options.cancelAfter)controller.abort();await new Promise(r=>setTimeout(r,0));}};
  let pdf,error;
  try{
    const box={x:0,y:0,width:320,height:240},page=writer.beginPage({mediaBoxPt:box,cropBoxPt:box,trimBoxPt:box,bleedBoxPt:box});
    await page.path([{type:'M',values:[0,0]},{type:'L',values:[320,0]},{type:'L',values:[320,240]},{type:'L',values:[0,240]},{type:'Z',values:[]}],{fill:{kind:'solid',rgb:[222/255,217/255,184/255],alpha:1},fillRule:'nonzero',order:'fill-stroke'});
    page.save();page.transform([1,0,0,-1,20.25,215.25]);page.useState({opacity:options.opacity??.7,blend:'normal'});
    if(options.matrix)page.transform(options.matrix);
    await appendPdfPhoto({element,source,sourceSizePx:{width:sourceWidth,height:sourceHeight},photoQuality:options.quality??.9},page,page,control);
    page.restore();page.end();file=writer.finish();
    let binary='';for(const byte of file.bytes)binary+=String.fromCharCode(byte);pdf=btoa(binary);
  }catch(e){error=e instanceof Error?e.message:String(e);}
  finally{file?.release();writer.dispose();document.createElement=originalCreate;source.width=source.height=ref.width=ref.height=0;}
  return{pdf,reference,error,peak:ledger.peakBytes,used:ledger.usedBytes,canvasSizes:sizes,encodingSizes,encodingEvents,copyBackingPixels,contextSizes,sourceDimensions:[sourceWidth,sourceHeight],sourcePixels,released:created.every(c=>c.width===0&&c.height===0),yields,scratchAfter:resourceUsage().scratchPixels};
};
`;

function objects(base64: string) {
  const bytes = Buffer.from(base64, 'base64'), source = bytes.toString('latin1');
  const start = Number(/startxref\n(\d+)/.exec(source)![1]), lines = source.slice(start).split('\n');
  const count = Number(lines[1].split(' ')[1]);
  const entries = Array.from({ length: count - 1 }, (_, index) => ({ id: index + 1, start: Number(lines[index + 3].slice(0, 10)) })).sort((a, b) => a.start - b.start);
  return entries.map((entry, index) => {
    const value = source.slice(entry.start, entries[index + 1]?.start ?? start), marker = value.indexOf('\nstream\n');
    const dictionary = marker < 0 ? value : value.slice(0, marker);
    const length = marker < 0 ? 0 : Number(/\/Length (\d+)/.exec(dictionary)![1]);
    const data = marker < 0 ? undefined : bytes.subarray(entry.start + marker + 8, entry.start + marker + 8 + length);
    return { id: entry.id, dictionary, data, decoded: data && dictionary.includes('/FlateDecode') ? unzlibSync(data) : undefined };
  });
}

describe('M5 normalized bounded photo export', () => {
  let server: Server | undefined, browser: Browser | undefined, page: Page;
  const captures: { name: string; result: PhotoResult }[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const result = await build({ absWorkingDir: root, stdin: { contents: browserCode, loader: 'ts', resolveDir: root }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); }
      else if (request.url === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(result.outputFiles[0].contents); }
      else { response.statusCode = 404; response.end(); }
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true }); page = await browser.newPage();
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test port');
    await page.goto(`http://127.0.0.1:${address.port}`); await page.waitForFunction(() => 'pdfPhotoTest' in window);
  });
  afterAll(async () => {
    await browser?.close(); await new Promise<void>(resolve => { if (server) server.close(() => resolve()); else resolve(); });
    if (process.env.POSTER_PHOTO_PROBE === '1') {
      for (const { name, result } of captures) {
        if (result.pdf) await writeFile(`.local/m5-photo-${name}.pdf`, Buffer.from(result.pdf, 'base64'));
        if (result.reference) await writeFile(`.local/m5-photo-${name}-canvas.png`, Buffer.from(result.reference, 'base64'));
      }
      await writeFile('.local/m5-photo-probe.json', JSON.stringify(captures.map(({ name, result: { pdf, reference, ...result } }) => ({ name, ...result, pdfBytes: pdf ? Buffer.from(pdf, 'base64').length : 0 })), null, 2));
    }
  });
  async function render(name: string, options: PhotoOptions): Promise<PhotoResult> {
    const result = await page.evaluate(options => (window as unknown as { pdfPhotoTest(options: PhotoOptions): Promise<PhotoResult> }).pdfPhotoTest(options), options);
    captures.push({ name, result }); expect(result.used).toBe(0); expect(result.released).toBe(true); expect(result.scratchAfter).toBe(0);
    expect(result.canvasSizes.every(([width, height]) => width <= 4096 && height <= 4096 && width * height <= 512 * 512)).toBe(true);
    return result;
  }
  it('encodes the actual opaque source as one RGB JPEG with smooth sampling', async () => {
    const result = await render('opaque', {}); expect(result.error).toBeUndefined();
    const images = objects(result.pdf!).filter(object => object.dictionary.includes('/Subtype /Image'));
    expect(images).toHaveLength(1);
    for (const image of images) {
      expect(image.dictionary).toContain('/DCTDecode'); expect(image.dictionary).toContain('/DeviceRGB');
      expect(image.dictionary).toContain('/Interpolate true'); expect(image.dictionary).not.toContain('/SMask');
      expect(image.data![0]).toBe(255); expect(image.data![1]).toBe(216);
    }
    expect(result.canvasSizes).toHaveLength(4); expect(result.peak).toBeLessThan(24 * 1024 * 1024);
    expect(result.encodingEvents).toEqual(['encoded', 'delivered', 'copy']); expect(result.copyBackingPixels).toBe(0);
  });
  it('streams one lossless RGB and alpha image when the source has transparency', async () => {
    const result = await render('alpha', { alpha: true }); expect(result.error).toBeUndefined();
    const images = objects(result.pdf!).filter(object => object.dictionary.includes('/Subtype /Image'));
    expect(images).toHaveLength(2); expect(images.every(object => object.dictionary.includes('/FlateDecode'))).toBe(true);
    const masks = images.filter(object => object.dictionary.includes('/DeviceGray'));
    expect(masks.some(object => object.decoded!.some(value => value === 0))).toBe(true);
    expect(masks.some(object => object.decoded!.some(value => value > 0 && value < 255))).toBe(true);
    expect(images.filter(object => object.dictionary.includes('/DeviceRGB')).every(object => /\/SMask \d+ 0 R/.test(object.dictionary))).toBe(true);
  });
  it('changes photo compression quality without changing dimensions or vector geometry', async () => {
    const low = await render('low-quality', { quality: 0.2 }), high = await render('high-quality', { quality: 1 });
    expect(low.error).toBeUndefined(); expect(high.error).toBeUndefined();
    expect(Buffer.from(high.pdf!, 'base64').length).toBeGreaterThan(Buffer.from(low.pdf!, 'base64').length * 1.5);
    const content = (result: PhotoResult) => objects(result.pdf!).filter(object => object.decoded && !object.dictionary.includes('/Subtype /Image')).map(object => Buffer.from(object.decoded!).toString()).join('');
    expect(content(low)).toBe(content(high));
  });
  it.each(['ellipse', 'rounded', 'diamond', 'triangle', 'star'] as const)('uses the existing %s mask and asymmetric cover mapping', async mask => {
    const result = await render(mask, { mask, crop: { x: .1, y: .1, width: .8, height: .6 }, alpha: true });
    expect(result.error).toBeUndefined(); expect(objects(result.pdf!).some(object => object.dictionary.includes('/SMask'))).toBe(true);
  });
  it('centers contain independently of cover crop values', async () => {
    const first = await render('contain', { fit: 'contain' });
    const second = await render('contain-crop', { fit: 'contain', crop: { x: .2, y: .3, width: .5, height: .4 } });
    expect(first.error).toBeUndefined(); expect(second.error).toBeUndefined(); expect(first.pdf).toBe(second.pdf);
  });
  it.each([
    ['downscale', [.47, 0, 0, .47, 0, 0]],
    ['rotation', [.866025404, .5, -.5, .866025404, 75, 0]],
    ['shear', [.9, .12, .17, .9, 0, 0]],
  ] as const)('exports a continuous opaque or alpha image under %s with bounded allocation', async (name, matrix) => {
    for (const alpha of [false, true]) {
      const result = await render(`${name}-${alpha ? 'alpha' : 'opaque'}`, { matrix: [...matrix], flat: true, alpha });
      expect(result.error).toBeUndefined();
      const images = objects(result.pdf!).filter(object => object.dictionary.includes('/Subtype /Image'));
      expect(images.filter(object => object.dictionary.includes('/DCTDecode')).length).toBe(alpha ? 0 : 1);
      expect(images.every(object => object.dictionary.includes('/Interpolate true'))).toBe(true);
    }
  });
  it.each(['readback', 'encode', 'budget'] as const)('releases canvases and budget after %s failure', async failure => {
    const result = await render(failure, { failure }); expect(result.error).toMatch(/injected|JPEG/); expect(result.pdf).toBeUndefined();
  });
  it('observes cancellation between bounded photo work units and releases everything', async () => {
    const result = await render('cancel', { cancelAfter: 6, alpha: true }); expect(result.error).toBeTruthy(); expect(result.pdf).toBeUndefined(); expect(result.yields).toBe(6);
  });
  it('rejects an oversized opaque encoding allowance before allocating the full canvas', async () => {
    const result = await render('opaque-capacity', { sourceSize: [4000, 3000], flat: true });
    expect(result.error).toMatch(/预算|容量|工作/); expect(result.pdf).toBeUndefined(); expect(result.encodingSizes).toEqual([]);
    expect(result.contextSizes.every(([width, height]) => width <= 512 && height <= 512)).toBe(true);
  });
  it('encodes a 10.5-megapixel source at native size while releasing backing before its Blob copy', async () => {
    const result = await render('opaque-large', { sourceSize: [3500, 3000], flat: true });
    expect(result.error).toBeUndefined(); expect(result.encodingSizes).toEqual([[3500, 3000]]);
    expect(result.copyBackingPixels).toBe(0); expect(result.peak).toBeLessThanOrEqual(64 * 1024 * 1024);
    const images = objects(result.pdf!).filter(object => object.dictionary.includes('/Subtype /Image'));
    expect(images).toHaveLength(1); expect(images[0].dictionary).toContain('/Width 3500 /Height 3000');
  });
  it('rejects a Blob above the file limit without making an arrayBuffer', async () => {
    const result = await render('oversized', { failure: 'oversized' });
    expect(result.error).toMatch(/预留上限/); expect(result.encodingEvents).toEqual(['encoded', 'delivered']); expect(result.copyBackingPixels).toBeUndefined();
  });
  it('cleans up an arrayBuffer failure after releasing the canvas', async () => {
    const result = await render('arraybuffer', { failure: 'arraybuffer' }); expect(result.error).toBe('injected arraybuffer'); expect(result.copyBackingPixels).toBe(0);
  });
  it('waits for a late encoding callback before cancelling and cannot revive backing', async () => {
    const result = await render('encoding-cancel', { abortDuringEncode: true });
    expect(result.error).toBeTruthy(); expect(result.encodingEvents).toEqual(['encoded', 'delivered']); expect(result.copyBackingPixels).toBeUndefined();
  });
  it('keeps a large transparent source native-sized with bounded row readback', async () => {
    const result = await render('alpha-large', { sourceSize: [1600, 1600], alpha: true, flat: true });
    expect(result.error).toBeUndefined(); expect(result.encodingSizes).toEqual([]); expect(result.peak).toBeLessThan(12 * 1024 * 1024);
    const images = objects(result.pdf!).filter(object => object.dictionary.includes('/Subtype /Image'));
    expect(images).toHaveLength(2); expect(images.every(object => object.dictionary.includes('/Width 1600 /Height 1600'))).toBe(true);
  });
  it.each(['gray', 'cmyk', 'exif'] as const)('normalizes a browser-decoded %s JPEG into one actual RGB JPEG', async kind => {
    const result = await render(kind, { fixture: JPEG_FIXTURES[kind], quality: 1 }); expect(result.error).toBeUndefined();
    const dimensions = kind === 'exif' ? [12, 8] : [16, 12]; expect(result.sourceDimensions).toEqual(dimensions);
    const images = objects(result.pdf!).filter(object => object.dictionary.includes('/Subtype /Image'));
    expect(images).toHaveLength(1); expect(images[0].dictionary).toContain(`/Width ${dimensions[0]} /Height ${dimensions[1]}`);
    expect(images[0].dictionary).toContain('/DeviceRGB'); expect(images[0].dictionary).toContain('/DCTDecode');
    expect(images[0].data).not.toEqual(Buffer.from(JPEG_FIXTURES[kind].split(',')[1], 'base64'));
    const normalized = await page.evaluate(async encoded => {
      const image = new Image(); image.src = `data:image/jpeg;base64,${encoded}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      const pixels = Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data); canvas.width = canvas.height = 0; return pixels;
    }, images[0].data!.toString('base64'));
    const errors = normalized.map((value, index) => Math.abs(value - result.sourcePixels![index]));
    expect(Math.max(...errors)).toBeLessThanOrEqual(6); expect(errors.reduce((sum, value) => sum + value, 0) / errors.length).toBeLessThanOrEqual(2);
  });
});
