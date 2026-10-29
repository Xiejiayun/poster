export type OutlineCommand =
  | { type: 'M'|'L'; values: [number,number] }
  | { type: 'Q'; values: [number,number,number,number] }
  | { type: 'C'; values: [number,number,number,number,number,number] }
  | { type: 'Z'; values: [] };
export type TextBounds = { x:number; y:number; width:number; height:number };
export interface LayoutDiagnostic {
  code: 'missing-glyph'|'overflow-horizontal'|'overflow-vertical'|'arc-newline'|'arc-overflow'|'font-unavailable'|'font-invalid'|'layout-budget';
  severity:'error'; start:number; end:number; message:string;
}
export interface LayoutPath { runIndex:number; commands:readonly OutlineCommand[] }
export interface TextLayout {
  engineVersion:string; inputDigest:string;
  paths:readonly LayoutPath[];
  glyphs:readonly {gid:number;fontId:string;sourceDigest:string;runIndex:number;start:number;end:number;transform:readonly [number,number,number,number,number,number];advanceX:number;advanceY:number}[];
  groups:readonly {start:number;end:number;runIndex:number;glyphIndices:readonly number[];logicalBounds:TextBounds}[];
  lines:readonly {start:number;end:number;baseline:number;logicalBounds:TextBounds}[];
  logicalBounds:TextBounds;inkBounds:TextBounds;
  diagnostics:readonly LayoutDiagnostic[];
}
