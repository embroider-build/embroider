import { afterAll, describe, test, expect } from 'vitest';
import { rollup } from 'rollup';
import { rolldown } from 'rolldown';
import type {
  InputOptions,
  OutputChunk,
  OutputOptions,
  Plugin,
  PluginContextMeta,
} from 'rollup';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import publicEntrypoints from '../src/rollup-public-entrypoints';
import hbs from '../src/rollup-hbs-plugin';

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'public-entrypoints-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

// `top` reaches `leaf` through `mid`, which isn't public.
const FILES = {
  'src/top.js':
    "import { mid } from './mid.js';\nexport function top() { return mid(); }\n",
  'src/mid.js':
    "import { leaf } from './leaf.js';\nexport function mid() { return leaf(); }\n",
  'src/leaf.js': "export function leaf() { return 'leaf'; }\n",
  'other/extra.js': "export const extra = 'extra';\n",
};

const bundlers = { rollup, rolldown } as unknown as Record<
  string,
  typeof rollup
>;

describe.each(Object.keys(bundlers))('publicEntrypoints with %s', (name) => {
  // Builds `files` with the plugin and returns the output's code by file name.
  async function build({
    files = FILES,
    include = ['top.js', 'leaf.js'],
    input,
    output = {},
    plugins = () => [],
  }: {
    files?: Record<string, string>;
    include?: string[];
    input?: (root: string) => InputOptions['input'];
    output?: OutputOptions;
    plugins?: (root: string) => Plugin[];
  } = {}) {
    const root = project(files);
    const bundle = await bundlers[name]({
      input: input?.(root),
      external: (id) => id.startsWith('@'),
      plugins: [
        publicEntrypoints({ srcDir: join(root, 'src'), include }),
        ...plugins(root),
      ],
    });
    const { output: chunks } = await bundle.generate({
      format: 'es',
      ...output,
    });
    await bundle.close();
    return Object.fromEntries(
      chunks.map((chunk) => [chunk.fileName, (chunk as OutputChunk).code])
    );
  }

  // The file names of the entries `build` outputs. On the paths that still
  // emit entries, rolldown can add a shared chunk (rolldown/rolldown#10991).
  async function buildEntries(options: Parameters<typeof build>[0]) {
    const files = await build(options);
    return Object.keys(files)
      .filter((fileName) => !/-[\w-]{8}\.js$/.test(fileName))
      .sort();
  }

  test('an entry that another entry reaches through a module in between keeps its own code', async () => {
    const files = await build({
      output: { chunkFileNames: '[name]-[hash].js' },
    });
    expect(Object.keys(files).sort()).toEqual(['leaf.js', 'top.js']);
    expect(files['leaf.js']).toMatch(/function leaf\(\)/);
  });

  test('entries keep their file names, whatever entryFileNames says', async () => {
    const files = await build({
      output: { entryFileNames: 'entries/[name]-[hash].js' },
    });
    expect(Object.keys(files).sort()).toEqual(['leaf.js', 'top.js']);
  });

  test("names Rollup would sanitize aren't changed", async () => {
    const files = await build({
      files: {
        'src/a+b.js': 'export const ab = 1;\n',
        'src/routes/[id].js': 'export const id = 1;\n',
      },
      include: ['**/*.js'],
    });
    expect(Object.keys(files).sort()).toEqual(['a+b.js', 'routes/[id].js']);
  });

  test("a sanitizeFileName of the config's own doesn't rename the entries", async () => {
    const files = await build({
      input: (root) => ({ 'own.extra': join(root, 'other/extra.js') }),
      output: { sanitizeFileName: (name) => name.replace(/\./g, '_') },
    });
    expect(Object.keys(files).sort()).toEqual([
      'leaf.js',
      'own_extra.js',
      'top.js',
    ]);
  });

  test('two files with the same name build one entry, as before', async () => {
    const entries = await buildEntries({
      files: {
        'src/a.js': 'export const js = 1;\n',
        'src/a.ts': 'export const ts = 1;\n',
        'src/b.js': 'export const b = 1;\n',
      },
      include: ['**/*.js'],
    });
    expect(entries).toEqual(['a.js', 'b.js']);
  });

  test('TypeScript files and template-only components are entries under their .js names', async () => {
    const files = await build({
      files: {
        'src/util.ts': 'export const util = 1;\n',
        'src/components/hello.hbs': 'Hello\n',
      },
      include: ['**/*.js'],
      plugins: () => [hbs({})],
    });
    expect(Object.keys(files).sort()).toEqual([
      'components/hello.js',
      'util.js',
    ]);
  });

  test("the config's own input object stays, named by entryFileNames", async () => {
    const files = await build({
      input: (root) => ({ extra: join(root, 'other/extra.js') }),
      output: { entryFileNames: 'own/[name].js' },
    });
    expect(Object.keys(files).sort()).toEqual([
      'leaf.js',
      'own/extra.js',
      'top.js',
    ]);
  });

  test("a function entryFileNames still names the config's own entries", async () => {
    const files = await build({
      input: (root) => ({ extra: join(root, 'other/extra.js') }),
      output: { entryFileNames: (chunk) => `own/${chunk.name}.mjs` },
    });
    expect(Object.keys(files).sort()).toEqual([
      'leaf.js',
      'own/extra.mjs',
      'top.js',
    ]);
  });

  test("an input key that is also an entry's name doesn't replace the entry", async () => {
    const options = {
      input: (root: string) => ({ 'leaf.js': join(root, 'other/extra.js') }),
      output: { entryFileNames: 'own/[name]' },
    };
    expect(await buildEntries(options)).toEqual([
      'leaf.js',
      'own/leaf.js',
      'top.js',
    ]);
    const files = await build(options);
    expect(files['leaf.js']).toMatch(/\bleaf\b/);
    expect(files['own/leaf.js']).toMatch(/\bextra\b/);
  });

  test("an input key that sanitizes to an entry's name doesn't take its file", async () => {
    const files = await build({
      files: { ...FILES, 'src/leaf_.js': "export const own = 'public';\n" },
      include: ['top.js', 'leaf.js', 'leaf_.js'],
      input: (root) => ({ 'leaf?.js': join(root, 'other/extra.js') }),
      output: { entryFileNames: 'own/[name]' },
    });
    expect(files['leaf_.js']).toMatch(/\bpublic\b/);
    expect(files['own/leaf_.js']).toMatch(/\bextra\b/);
  });

  test("an input key that a custom sanitizeFileName gives an entry's name doesn't take its file", async () => {
    const files = await build({
      input: (root) => ({ 'leaf-js': join(root, 'other/extra.js') }),
      output: {
        entryFileNames: 'own/[name]',
        sanitizeFileName: (name) => name.replace(/-/g, '.'),
      },
    });
    expect(files['leaf.js']).toMatch(/\bleaf\b/);
    expect(files['own/leaf.js']).toMatch(/\bextra\b/);
  });

  test("the config's own input for an entry's file keeps its name", async () => {
    const files = await build({
      input: (root) => ({ 'leaf-js': join(root, 'src/leaf.js') }),
      output: {
        entryFileNames: 'own/[name]',
        sanitizeFileName: (name) => name.replace(/-/g, '.'),
      },
    });
    expect(files['leaf.js']).toMatch(/\bleaf\b/);
    expect(files['own/leaf.js']).toMatch(/\bleaf\b/);
  });

  test('an entry whose id a plugin rewrites keeps its file name', async () => {
    const files = await build({
      plugins: () => [
        {
          name: 'rewrite-entry',
          resolveId(source, _importer, { isEntry }) {
            return isEntry && source.endsWith('leaf.js')
              ? `${source}?rewritten`
              : null;
          },
          load(id) {
            return id.endsWith('?rewritten')
              ? readFileSync(id.slice(0, -'?rewritten'.length), 'utf8')
              : null;
          },
        },
      ],
    });
    expect(files['leaf.js']).toMatch(/function leaf\(\)/);
  });

  // Windows doesn't allow control characters in file names.
  test.skipIf(process.platform === 'win32')(
    'an entry whose name has a control character keeps it',
    async () => {
      const entries = await buildEntries({
        files: {
          ...FILES,
          'src/new\nline.js': "export const own = 'public';\n",
        },
        include: ['top.js', 'leaf.js', 'new\nline.js'],
      });
      expect(entries).toContain('new\nline.js');
    }
  );

  for (const [kind, input] of [
    ['a string', (root: string) => join(root, 'other/extra.js')],
    ['an array', (root: string) => [join(root, 'other/extra.js')]],
  ] as const) {
    test(`entries are still built next to an input given as ${kind}`, async () => {
      const entries = await buildEntries({ input });
      expect(entries).toEqual(['extra.js', 'leaf.js', 'top.js']);
    });
  }

  test('entries are still built when a later plugin replaces the input', async () => {
    const entries = await buildEntries({
      plugins: (root) => [
        {
          name: 'replace-input',
          options(options) {
            return { ...options, input: join(root, 'other/extra.js') };
          },
        },
      ],
    });
    expect(entries).toEqual(['extra.js', 'leaf.js', 'top.js']);
  });
});

describe('publicEntrypoints options hook', () => {
  type Meta = Partial<PluginContextMeta> & { rolldownVersion?: string };

  function callOptions(meta: Meta) {
    const root = project(FILES);
    const plugin = publicEntrypoints({
      srcDir: join(root, 'src'),
      include: ['top.js', 'leaf.js'],
    });
    const hook = plugin.options as (
      this: { meta: Meta },
      options: InputOptions
    ) => InputOptions | null;
    return hook.call({ meta }, {});
  }

  test('leaves the input alone with Rollup and in watch mode', () => {
    for (const meta of [
      { rollupVersion: '4.0.0', watchMode: false },
      { rollupVersion: '4.0.0', watchMode: true },
      { rolldownVersion: '1.0.0', watchMode: true },
    ]) {
      expect(callOptions(meta)).toBe(null);
    }
  });

  test('adds the entries to the input in a rolldown build', () => {
    const options = callOptions({ rolldownVersion: '1.0.0', watchMode: false });
    expect(Object.keys(options?.input ?? {}).sort()).toEqual([
      'leaf.js',
      'top.js',
    ]);
  });
});
