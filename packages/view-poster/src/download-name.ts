export function safeDownloadName(value: string): string {
  let name = value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80).replace(/[. ]+$/g, '') || 'Poster';
  // Windows reserves device stems even when a file extension is appended.
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) name = `_${name}`;
  return name.slice(0, 80).replace(/[. ]+$/g, '');
}
