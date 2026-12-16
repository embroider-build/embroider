import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'path';
import walkSync from 'walk-sync';
import MagicString from 'magic-string';
import type { Plugin, PluginContext } from 'rollup';

interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: any;
}

interface GlobCall {
  node: AstNode;
  // Normalized and relative to the importer, without the leading `./`, and
  // with `!` kept on the excluding ones.
  patterns: string[];
  eager: boolean;
  // The export to take from each match, Vite's `import` option. Undefined for
  // the whole module.
  importName: string | undefined;
}

function isImportMetaGlob(node: AstNode): boolean {
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'MetaProperty' &&
    node.object.meta.name === 'import' &&
    node.object.property.name === 'meta' &&
    node.property.type === 'Identifier' &&
    node.property.name === 'glob'
  );
}

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AstNode).type === 'string'
  );
}

function findGlobCalls(
  context: PluginContext,
  node: AstNode,
  id: string,
  calls: AstNode[] = []
): AstNode[] {
  if (node.type === 'CallExpression' && isImportMetaGlob(node.callee)) {
    calls.push(node);
    return calls;
  }

  if (isImportMetaGlob(node)) {
    context.error(
      `import.meta.glob in ${id} must be called directly, as import.meta.glob(...).`
    );
  }

  for (let key of Object.keys(node)) {
    let value = node[key];
    let children = Array.isArray(value) ? value : [value];
    for (let child of children) {
      if (isNode(child)) {
        findGlobCalls(context, child, id, calls);
      }
    }
  }

  return calls;
}

function stringValue(node: AstNode | undefined): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return undefined;
}

function leadingUps(pattern: string): number {
  return pattern.match(/^(\.\.\/)*/)![0].length / 3;
}

function readGlobCall(
  context: PluginContext,
  node: AstNode,
  id: string
): GlobCall {
  let [patternArg, optionsArg, ...rest] = node.arguments as AstNode[];
  let where = `import.meta.glob in ${id}`;

  if (
    patternArg?.type === 'ArrayExpression' &&
    patternArg.elements.length === 0
  ) {
    context.error(`${where}: the array of patterns is empty.`);
  }
  let patternNodes: (AstNode | undefined)[] =
    patternArg?.type === 'ArrayExpression' ? patternArg.elements : [patternArg];
  let values = patternNodes.map(stringValue);
  if (values.some((p) => p === undefined)) {
    context.error(
      `${where}: the first argument must be a string literal or an array of string literals.`
    );
  }

  let patterns = (values as string[]).map((pattern) => {
    let exclude = pattern.startsWith('!');
    let path = exclude ? pattern.slice(1) : pattern;
    if (!path.startsWith('./') && !path.startsWith('../')) {
      context.error(
        `${where}: "${pattern}" must be relative to the file, starting with ./ or ../.`
      );
    }
    // Folds a `..` after the start, like `./a/../../b`, into the leading run.
    let normalized = posix.normalize(path);
    return exclude ? `!${normalized}` : normalized;
  });

  let eager = false;
  let importName: string | undefined;
  if (optionsArg) {
    let unsupported = () =>
      context.error(
        `${where}: the only supported options are a literal \`eager\` boolean and a literal \`import\` string.`
      );
    if (optionsArg.type !== 'ObjectExpression') {
      unsupported();
    }
    for (let property of optionsArg.properties as AstNode[]) {
      let key =
        property.type === 'Property' && !property.computed
          ? property.key.name ?? property.key.value
          : undefined;
      if (
        key === 'eager' &&
        property.value.type === 'Literal' &&
        typeof property.value.value === 'boolean'
      ) {
        eager = property.value.value;
      } else if (
        key === 'import' &&
        stringValue(property.value) !== undefined
      ) {
        let value = stringValue(property.value)!;
        // As in Vite, '' and '*' are the whole module.
        if (value === '' || value === '*') {
          importName = undefined;
        } else if (
          /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u.test(value)
        ) {
          importName = value;
        } else {
          context.error(
            `${where}: \`import\` must be "*" or an identifier, but got "${value}".`
          );
        }
      } else {
        unsupported();
      }
    }
  }

  if (rest.length > 0) {
    context.error(`${where}: expected at most two arguments.`);
  }

  return { node, patterns, eager, importName };
}

// Matches the patterns from `base`, the directory shared by all of them, so
// `../` patterns work, and returns the files as keys relative to the importer,
// the way Vite writes them.
function matchFiles(file: string, base: string, patterns: string[]): string[] {
  let dir = dirname(file);
  let fromBase = (pattern: string) =>
    posix.join(relative(base, dir).split(sep).join('/'), pattern);

  let globs = patterns.filter((p) => !p.startsWith('!')).map(fromBase);
  let ignore = patterns
    .filter((p) => p.startsWith('!'))
    .map((p) => fromBase(p.slice(1)));

  return walkSync(base, {
    globs,
    ignore: [...ignore, '**/node_modules/**'],
    directories: false,
  })
    .map((match) => join(base, match))
    .filter((match) => match !== file)
    .map((match) => {
      let key = relative(dir, match).split(sep).join('/');
      return key.startsWith('../') ? key : `./${key}`;
    })
    .sort();
}

// RFC 939 lets an addon use `import.meta.glob` in its own source, but not in
// what it publishes, so its build replaces each call with an object of the
// modules it matches. Patterns can't reach outside `srcDir`, the way the RFC
// keeps them inside the package.
export default function importMetaGlob(args: { srcDir: string }): Plugin {
  return {
    name: 'import-meta-glob',

    transform: {
      // Runs after the other transforms (Babel, TypeScript, template
      // compilation), so it gets plain JavaScript wherever it's listed.
      order: 'post',
      handler(code, id) {
        if (!code.includes('import.meta.glob')) {
          return null;
        }

        let calls = findGlobCalls(this, this.parse(code) as AstNode, id).map(
          (node) => readGlobCall(this, node, id)
        );
        if (calls.length === 0) {
          return null;
        }
        // Only a query: `#` is allowed in directory names.
        let file = id.replace(/\?.*$/, '');
        if (id.startsWith('\0') || !isAbsolute(file)) {
          this.error(
            `import.meta.glob in ${id} can't be expanded, because the module isn't a file.`
          );
        }
        let srcDir = resolve(args.srcDir);
        let s = new MagicString(code);
        let imports: string[] = [];

        calls.forEach(({ node, patterns, eager, importName }, callIndex) => {
          let ups = Math.max(
            ...patterns.map((p) => leadingUps(p.replace(/^!/, '')))
          );
          let base = resolve(dirname(file), '../'.repeat(ups));
          let fromSrc = relative(srcDir, base);
          if (
            fromSrc === '..' ||
            fromSrc.startsWith(`..${sep}`) ||
            isAbsolute(fromSrc)
          ) {
            this.error(
              `import.meta.glob in ${id}: the patterns reach outside ${args.srcDir}.`
            );
          }
          // So a matching file added later is picked up in watch mode.
          this.addWatchFile(base);

          let entries = matchFiles(file, base, patterns).map(
            (key, fileIndex) => {
              let specifier = JSON.stringify(key);
              if (eager) {
                let name = `__embroider_glob_${callIndex}_${fileIndex}`;
                let binding = importName
                  ? `{ ${importName} as ${name} }`
                  : `* as ${name}`;
                imports.push(`import ${binding} from ${specifier};`);
                return `${specifier}: ${name}`;
              }
              let load = `import(${specifier})`;
              if (importName) {
                load += `.then((m) => m[${JSON.stringify(importName)}])`;
              }
              return `${specifier}: () => ${load}`;
            }
          );
          s.overwrite(node.start, node.end, `{${entries.join(', ')}}`);
        });

        if (imports.length > 0) {
          s.prepend(`${imports.join('\n')}\n`);
        }

        return { code: s.toString(), map: s.generateMap({ hires: true }) };
      },
    },
  };
}
