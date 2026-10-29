declare module 'poster:bundled-assets' {
  export const photos: Readonly<Record<string, { metadata: import('@unidocs/doctype-poster').PhotoResource; base64: string }>>;
  export const fonts: Readonly<Record<string, { byteLength: number; base64: string }>>;
}
