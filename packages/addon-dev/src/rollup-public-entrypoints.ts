import walkSync from 'walk-sync';
import path from 'path';
import { realpathSync } from 'fs';
import minimatch from 'minimatch';

import type { InputOption, Plugin } from 'rollup';

function normalizeFileExt(fileName: string) {
  return fileName.replace(/(?<!\.d)\.ts|\.hbs|\.gts|\.gjs$/, '.js');
}

// What the default sanitizeFileName replaces with `_` in an input entry's
// name, which includes the brackets of file name patterns. An emitted
// chunk's `fileName` is used as it is.
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME = /[\x00-\x1F"#$%&*+,:;<=>?[\]^`{|}\x7F]/;
const UNSAFE_NAMES = new RegExp(UNSAFE_NAME.source, 'g');

export default function publicEntrypoints(args: {
  srcDir: string;
  include: string[];
  exclude?: string[];
}): Plugin {
  const allEntryPoints: Set<string> = new Set();

  // Rolldown turns an emitted entry that another entry reaches through a
  // module in between into a facade over a hashed chunk
  // (rolldown/rolldown#10991); an `input` entry stays whole. So in a
  // rolldown build entries go in `input` from the `options` hook, and the
  // rest are emitted.
  let foundEntries: [string, string][] | undefined;
  let inputEntries: Map<string, string> = new Map();
  // The input entries still in `input` once the build starts, each with the
  // path the bundler resolves it to.
  let builtAsInput: Map<string, string> = new Map();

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

    options(options) {
      foundEntries = undefined;
      inputEntries = new Map();

      // Only rolldown needs this. In watch mode the entries are emitted from
      // `buildStart`, which looks for them after a short delay (and
      // rolldown's watcher runs this hook only once).
      let { rolldownVersion } = this.meta as { rolldownVersion?: string };
      if (!rolldownVersion || this.meta.watchMode) {
        return null;
      }

      // Turning a string or array input into an object would rename the
      // config's own entries, so with one, the entries are emitted.
      let input = inputAsObject(options.input);
      if (!input) {
        return null;
      }

      foundEntries = findEntries();
      let counts: Map<string, number> = new Map();
      for (let [fileName] of foundEntries) {
        counts.set(fileName, (counts.get(fileName) ?? 0) + 1);
      }
      // A name the config's input already has, even once sanitized
      // (`leaf?.js` is named `leaf_.js`), is emitted, as are two files with
      // the same name and a name the bundler would rename.
      let taken = new Set(
        Object.keys(input).flatMap((key) => [
          key,
          key.replace(UNSAFE_NAMES, '_'),
        ])
      );
      for (let [fileName, id] of foundEntries) {
        if (
          counts.get(fileName) === 1 &&
          !UNSAFE_NAME.test(fileName) &&
          !taken.has(fileName)
        ) {
          inputEntries.set(fileName, id);
        }
      }
      if (inputEntries.size === 0) {
        return null;
      }

      return {
        ...options,
        input: { ...input, ...Object.fromEntries(inputEntries) },
      };
    },

    outputOptions(options) {
      if (inputEntries.size === 0) {
        return null;
      }

      // Each entry keeps its own file name, as an emitted chunk's `fileName`
      // did, whatever `entryFileNames` and `sanitizeFileName` say.
      let { entryFileNames = '[name].js', sanitizeFileName } = options;
      let sanitize =
        typeof sanitizeFileName === 'function' ? sanitizeFileName : undefined;
      return {
        ...options,
        entryFileNames(chunk) {
          // A custom sanitizeFileName can give a chunk of the config's own
          // input an entry's name, so check its module too.
          let { name, facadeModuleId } = chunk;
          if (
            facadeModuleId &&
            builtAsInput.get(name) === path.resolve(facadeModuleId)
          ) {
            return name;
          }
          return typeof entryFileNames === 'function'
            ? entryFileNames(chunk)
            : entryFileNames;
        },
        ...(sanitize && {
          sanitizeFileName: (name: string) =>
            builtAsInput.has(name) ? name : sanitize(name),
        }),
      };
    },

    async buildStart(options) {
      let entries = foundEntries;
      // Watching, look again for entries added or deleted since.
      if (!entries || this.meta.watchMode) {
        // wait a bit first https://github.com/nodejs/node/issues/4760
        await new Promise((resolve) => setTimeout(resolve, 50));
        entries = findEntries();
      }

      for (const name of allEntryPoints) {
        this.addWatchFile(path.resolve(args.srcDir, name));
      }

      // A later plugin can still have replaced the input. Resolving both
      // paths makes their separators match.
      let { input } = options;
      builtAsInput = new Map(
        [...inputEntries]
          .filter(
            ([fileName, id]) =>
              !Array.isArray(input) &&
              typeof input[fileName] === 'string' &&
              path.resolve(input[fileName]) === path.resolve(id)
          )
          .map(([fileName, id]) => [fileName, realPath(id)])
      );

      for (let [fileName, id] of entries) {
        if (!builtAsInput.has(fileName) || inputEntries.get(fileName) !== id) {
          this.emitFile({ type: 'chunk', id, fileName });
        }
      }
    },
  };
}

// The path a bundler resolves a file to, through symlinks. A template-only
// component's `.js` doesn't exist, but its directory does.
function realPath(file: string): string {
  let resolved = path.resolve(file);
  try {
    return realpathSync(resolved);
  } catch {
    try {
      return path.join(
        realpathSync(path.dirname(resolved)),
        path.basename(resolved)
      );
    } catch {
      return resolved;
    }
  }
}

function inputAsObject(
  input: InputOption | undefined
): Record<string, string> | undefined {
  if (input === undefined) {
    return {};
  }
  if (Array.isArray(input)) {
    return input.length === 0 ? {} : undefined;
  }
  if (typeof input === 'string') {
    return undefined;
  }
  return input;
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
