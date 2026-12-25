import walkSync from 'walk-sync';
import path from 'path';
import minimatch from 'minimatch';

import type { Plugin } from 'rollup';

function normalizeFileExt(fileName: string) {
  return fileName.replace(/(?<!\.d)\.ts|\.hbs|\.gts|\.gjs$/, '.js');
}

// File names that both bundlers keep as they are when an `input` key has them.
const PLAIN_NAME = /^[\w./-]+$/;

export default function publicEntrypoints(args: {
  srcDir: string;
  include: string[];
  exclude?: string[];
}): Plugin {
  const allEntryPoints: Set<string> = new Set();

  // The entrypoints passed as `input`, by file name. The rest are emitted.
  let inputEntries: Map<string, string> = new Map();

  // Every public entrypoint, as its file name and id.
  function findEntries(): [string, string][] {
    const include = [
      ...args.include,
      '**/*.hbs',
      '**/*.ts',
      '**/*.gts',
      '**/*.gjs',
    ];
    let matches = walkSync(args.srcDir, {
      globs: include,
      ignore: args.exclude,
    });

    matches.forEach((m) => allEntryPoints.add(m));

    let entries: [string, string][] = [];

    for (let name of matches) {
      // the matched file, but with the extension swapped with .js
      let normalizedName = normalizeFileExt(name);

      // anything that doesn't match the users patterns, and wasn't a template-only
      // component needs to be an entry "as-is" so that other plugins may handle it.
      let isTO = isTemplateOnly(matches, name);

      let isHbs = path.extname(name) === '.hbs';

      // hbs for-colocated components is handled by the rollup-hbs-plugin
      // hbs for template-only components is handled in the isTO block
      if (isHbs && !isTO) {
        continue;
      }

      // these entries matched are **/*.hbs glob and are
      // guaranteed to not have any corresponding file as a co-located component would have.
      if (isTO) {
        entries.push([normalizedName, path.join(args.srcDir, normalizedName)]);
        continue;
      }

      // anything that matches one of the user's patterns is definitely an entry
      let isUserDefined = args.include.some((pattern) =>
        minimatch(name, pattern)
      );

      // additionally, we want entries where the pattern matches the supported
      // file extensions above (TS, GTS, etc) as if they were already the built JS.
      let wouldMatchIfBuilt = include.some((pattern) =>
        minimatch(normalizedName, pattern)
      );

      if (isUserDefined || wouldMatchIfBuilt) {
        entries.push([normalizedName, path.join(args.srcDir, name)]);
      }
    }

    return entries;
  }

  return {
    name: 'addon-modules',

    // Entrypoints go in `input` because rolldown splits an emitted one that
    // another entry also uses into a facade and a hashed chunk
    // (rolldown/rolldown#10991).
    options(options) {
      inputEntries = new Map();

      // Most addons have no `input` of their own. That's undefined here, or an
      // empty array from Rollup's CLI.
      let { input = {} } = options;
      if (Array.isArray(input) && input.length === 0) {
        input = {};
      }

      // Rolldown's watcher runs this hook only once, so a rebuild would fail on
      // an entry deleted since. And only an object `input` can name an entry.
      if (
        this.meta.watchMode ||
        typeof input === 'string' ||
        Array.isArray(input)
      ) {
        return null;
      }

      for (let [fileName, id] of findEntries()) {
        if (PLAIN_NAME.test(fileName) && !(fileName in input)) {
          inputEntries.set(fileName, id);
        }
      }

      return {
        ...options,
        input: { ...input, ...Object.fromEntries(inputEntries) },
      };
    },

    outputOptions(options) {
      let { entryFileNames = '[name].js' } = options;
      return {
        ...options,
        entryFileNames(chunk) {
          if (inputEntries.has(chunk.name)) {
            return chunk.name;
          }
          return typeof entryFileNames === 'function'
            ? entryFileNames(chunk)
            : entryFileNames;
        },
      };
    },

    async buildStart() {
      // wait a bit first https://github.com/nodejs/node/issues/4760
      await new Promise((resolve) => setTimeout(resolve, 50));
      let entries = findEntries();

      for (const name of allEntryPoints) {
        this.addWatchFile(path.resolve(args.srcDir, name));
      }

      for (let [fileName, id] of entries) {
        if (!inputEntries.has(fileName)) {
          this.emitFile({ type: 'chunk', id, fileName });
        }
      }
    },
  };
}

function isTemplateOnly(matches: string[], filePath: string) {
  let isHbs = path.extname(filePath) === '.hbs';

  if (!isHbs) return false;

  let correspondingFileGlob = path.join(
    path.dirname(filePath),
    path.basename(filePath).replace(/hbs$/, '*')
  );

  let relatedFiles = matches.filter((match) =>
    minimatch(match, correspondingFileGlob)
  );
  let isTO = relatedFiles.filter((x) => x !== filePath).length === 0;

  return isTO;
}
