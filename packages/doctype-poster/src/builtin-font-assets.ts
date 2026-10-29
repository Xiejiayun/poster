/** File and module names are shared by the build, browser loader and render tests. */
export interface BuiltinFontAsset { file: string; module: string; mediaType: 'font/otf' | 'font/ttf' | 'font/woff2'; format: 'opentype' | 'truetype' | 'woff2' }
export const BUILTIN_FONT_ASSETS: Readonly<Record<string, BuiltinFontAsset>> = Object.freeze({
  'noto-regular': { file: 'NotoSansSC-Regular.subset.otf', module: 'font-regular.mjs', mediaType: 'font/otf', format: 'opentype' },
  'noto-bold': { file: 'NotoSansSC-Bold.subset.otf', module: 'font-bold.mjs', mediaType: 'font/otf', format: 'opentype' },
  'bodoni-regular': { file: 'BodoniModa-Regular.ttf', module: 'font-bodoni-regular.mjs', mediaType: 'font/ttf', format: 'truetype' },
  'bodoni-bold': { file: 'BodoniModa-Bold.ttf', module: 'font-bodoni-bold.mjs', mediaType: 'font/ttf', format: 'truetype' },
  'dm-regular': { file: 'DMSans-Regular.ttf', module: 'font-dm-regular.mjs', mediaType: 'font/ttf', format: 'truetype' },
  'dm-bold': { file: 'DMSans-Bold.ttf', module: 'font-dm-bold.mjs', mediaType: 'font/ttf', format: 'truetype' },
  'noto-serif-regular': { file: 'NotoSerifSC-Variable.subset.woff2', module: 'font-noto-serif.mjs', mediaType: 'font/woff2', format: 'woff2' },
  'noto-serif-bold': { file: 'NotoSerifSC-Variable.subset.woff2', module: 'font-noto-serif.mjs', mediaType: 'font/woff2', format: 'woff2' },
});
