import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({ resolve: { conditions: ['poster-source'], alias: { '@unidocs/doctype-poster': fileURLToPath(new URL('../packages/doctype-poster/src/index.ts', import.meta.url)) } }, test: { include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'], maxWorkers: 2 } });
