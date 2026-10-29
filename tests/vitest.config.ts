import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({ resolve: { conditions: ['poster-source'], alias: [
  {find:/^@unidocs\/doctype-poster$/,replacement:fileURLToPath(new URL('../packages/doctype-poster/src/index.ts',import.meta.url))},
  {find:/^@unidocs\/doctype-poster\/text-layout$/,replacement:fileURLToPath(new URL('../packages/doctype-poster/src/text-layout/index.ts',import.meta.url))},
] }, test: { include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'], maxWorkers: 2 } });
