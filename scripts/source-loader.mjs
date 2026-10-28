// Local Poster TypeScript sources use NodeNext `.js` imports. Node 24 strips
// types but does not resolve those source extensions.
// Scope the fallback to existing sibling TS files; compiled/dependency JS and
// package resolution keep Node's normal behavior. No upstream file is changed.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !context.parentURL?.startsWith('file:') || !specifier.startsWith('.') || !specifier.endsWith('.js')) throw error;
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
      if (!existsSync(fileURLToPath(candidate))) throw error;
      return nextResolve(candidate.href, context);
    }
  },
});
