import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        context.parentURL?.endsWith('.ts') &&
        /^\.{1,2}\//.test(specifier) &&
        !/\.[a-zA-Z0-9]+$/.test(specifier)
      ) {
        return nextResolve(specifier + '.ts', context);
      }

      throw error;
    }
  },
});
