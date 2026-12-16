import { createRequire } from 'module';
import { resolve } from 'path';

/**
 * Module ids that never belong in the dev bundle of an app:
 *
 * - private modules (`-internals`, `-internal-utils`, `lib/`)
 * - the template compiler, which apps load only on purpose
 * - test support, which pulls in `ember-testing`
 */
const skip = /\/-internal|\/lib\/|^ember-source\/@ember\/(template-compil|test\/)/;

/**
 * The public `@ember/*` and `@glimmer/tracking` modules of the app's ember-source,
 * as the ids that the dep optimizer sees (`ember-source/@ember/helper/index.js`).
 *
 * Vite finds deps by scanning the app at startup.
 * A dep that the scan did not see, like the first `import { on } from '@ember/modifier'` in a new file,
 * makes Vite optimize again and reload every open page.
 * With all of ember-source listed up front, that never happens for Ember's own modules.
 *
 * Returns an empty list when ember-source does not resolve or is not a v2 addon.
 */
export function emberSourceModules(root: string): string[] {
  let pkg: { 'ember-addon'?: { version?: number; 'renamed-modules'?: Record<string, string> } };

  try {
    pkg = createRequire(resolve(root, 'package.json'))('ember-source/package.json');
  } catch {
    return [];
  }

  let addon = pkg['ember-addon'];

  if (addon?.version !== 2 || !addon['renamed-modules']) {
    return [];
  }

  let ids: string[] = [];

  for (let id of Object.values(addon['renamed-modules'])) {
    let isPublic = id.startsWith('ember-source/@ember/') || id.startsWith('ember-source/@glimmer/tracking/');

    if (isPublic && !skip.test(id)) {
      ids.push(id);
    }
  }

  return ids;
}
