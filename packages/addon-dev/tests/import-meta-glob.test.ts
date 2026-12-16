import { afterAll, describe, test, expect } from 'vitest';
import { rollup } from 'rollup';
import type { Plugin } from 'rollup';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import importMetaGlob from '../src/rollup-import-meta-glob';
import gjs from '../src/rollup-gjs-plugin';

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function project(
  files: Record<string, string>,
  prefix = 'import-meta-glob-'
): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

const TEMPLATES = {
  'src/templates/application.js': 'export default "application";\n',
  'src/templates/index.js': 'export default "index";\n',
  'src/templates/post/edit.js': 'export default "post/edit";\n',
};

// Builds `entry` with srcDir `src` and returns what the plugin turned it into,
// along with the files the build watches. `before` plugins are listed before
// this one and `after` plugins after it.
async function transform(
  root: string,
  entry: string,
  {
    before = [] as Plugin[],
    after = [] as Plugin[],
    input = join(root, entry),
  } = {}
) {
  const file = join(root, entry);
  let code: string | undefined;
  const bundle = await rollup({
    input,
    plugins: [
      ...before,
      importMetaGlob({ srcDir: join(root, 'src') }),
      ...after,
      {
        name: 'capture',
        transform: {
          order: 'post',
          handler(transformed, id) {
            if (id.startsWith(file)) code = transformed;
          },
        },
      },
    ],
  });
  const { watchFiles } = bundle;
  await bundle.close();
  return { code, watchFiles };
}

describe('importMetaGlob', () => {
  test('eager globs import every match, keyed like Vite', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/**/*.js', { eager: true });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./templates/application.js";
      import * as __embroider_glob_0_1 from "./templates/index.js";
      import * as __embroider_glob_0_2 from "./templates/post/edit.js";
      export const modules = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1, "./templates/post/edit.js": __embroider_glob_0_2};
      "
    `);
  });

  test('lazy globs map each match to a dynamic import', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/*.js');\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export const modules = {"./templates/application.js": () => import("./templates/application.js"), "./templates/index.js": () => import("./templates/index.js")};
      "
    `);
  });

  test('eager globs with import take that export from each match', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/*.js', { eager: true, import: 'default' });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import { default as __embroider_glob_0_0 } from "./templates/application.js";
      import { default as __embroider_glob_0_1 } from "./templates/index.js";
      export const modules = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1};
      "
    `);
  });

  test('lazy globs with import resolve to that export', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/*.js', { import: 'setup' });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export const modules = {"./templates/application.js": () => import("./templates/application.js").then((m) => m["setup"]), "./templates/index.js": () => import("./templates/index.js").then((m) => m["setup"])};
      "
    `);
  });

  test("import: '*' takes the whole module", async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/*.js', { eager: true, import: '*' });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./templates/application.js";
      import * as __embroider_glob_0_1 from "./templates/index.js";
      export const modules = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1};
      "
    `);
  });

  test('import can be a template literal, and its last value wins', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/*.js', { import: '*', eager: true, import: `default` });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import { default as __embroider_glob_0_0 } from "./templates/application.js";
      import { default as __embroider_glob_0_1 } from "./templates/index.js";
      export const modules = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1};
      "
    `);
  });

  test('an array of patterns can exclude with !', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob(['./templates/**/*.js', '!./templates/post/**'], { eager: false });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export const modules = {"./templates/application.js": () => import("./templates/application.js"), "./templates/index.js": () => import("./templates/index.js")};
      "
    `);
  });

  test('each call in a file gets its own names', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js': [
        "export const top = import.meta.glob('./templates/*.js', { eager: true });",
        "export const post = import.meta.glob('./templates/post/*.js', { eager: true });",
        '',
      ].join('\n'),
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./templates/application.js";
      import * as __embroider_glob_0_1 from "./templates/index.js";
      import * as __embroider_glob_1_0 from "./templates/post/edit.js";
      export const top = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1};
      export const post = {"./templates/post/edit.js": __embroider_glob_1_0};
      "
    `);
  });

  test('template literal patterns and a quoted eager key work', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js':
        "export const modules = import.meta.glob(`./templates/*.js`, { 'eager': true });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./templates/application.js";
      import * as __embroider_glob_0_1 from "./templates/index.js";
      export const modules = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1};
      "
    `);
  });

  test('a glob with no matches is an empty object', async () => {
    const root = project({
      'src/engine.js':
        "export const modules = import.meta.glob(['./missing/*.js', '!./missing/a.js']);\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export const modules = {};
      "
    `);
  });

  test('dotfiles and node_modules are not matched', async () => {
    const root = project({
      ...TEMPLATES,
      'src/templates/.hidden.js': 'export default "hidden";\n',
      'src/templates/node_modules/dep/index.js': 'export default "dep";\n',
      'src/engine.js':
        "export const modules = import.meta.glob('./templates/**/*.js');\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export const modules = {"./templates/application.js": () => import("./templates/application.js"), "./templates/index.js": () => import("./templates/index.js"), "./templates/post/edit.js": () => import("./templates/post/edit.js")};
      "
    `);
  });

  test('the importing file is not one of its matches', async () => {
    const root = project({
      'src/a.js': 'export default "a";\n',
      'src/b.js': 'export default "b";\n',
      'src/registry.js': "export default import.meta.glob('./*.js');\n",
    });

    const { code } = await transform(root, 'src/registry.js');

    expect(code).toMatchInlineSnapshot(`
      "export default {"./a.js": () => import("./a.js"), "./b.js": () => import("./b.js")};
      "
    `);
  });

  test('a # in a directory name is part of the path', async () => {
    const root = project(
      {
        ...TEMPLATES,
        'src/engine.js':
          "export default import.meta.glob('./templates/*.js');\n",
      },
      'import-meta-glob-c#-'
    );

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export default {"./templates/application.js": () => import("./templates/application.js"), "./templates/index.js": () => import("./templates/index.js")};
      "
    `);
  });

  test('the importing file is not one of its matches when its id has a query', async () => {
    const root = project({
      'src/a.js': 'export default "a";\n',
      'src/registry.js': "export default import.meta.glob('./*.js');\n",
    });
    const registry = join(root, 'src/registry.js');

    const { code } = await transform(root, 'src/registry.js', {
      // An entry id that the plugin below resolves to registry.js with a query,
      // the way some plugins add one.
      input: 'registry-with-query',
      before: [
        {
          name: 'query-id',
          resolveId(source) {
            if (source === 'registry-with-query') return `${registry}?query`;
          },
          load(id) {
            if (id === `${registry}?query`)
              return readFileSync(registry, 'utf8');
          },
        },
      ],
    });

    expect(code).toMatchInlineSnapshot(`
      "export default {"./a.js": () => import("./a.js")};
      "
    `);
  });

  test('../ patterns are keyed from the importer, and their base is watched', async () => {
    const root = project({
      ...TEMPLATES,
      'src/routes/index.js':
        "export default import.meta.glob('../templates/*.js', { eager: true });\n",
    });

    const { code, watchFiles } = await transform(root, 'src/routes/index.js');

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "../templates/application.js";
      import * as __embroider_glob_0_1 from "../templates/index.js";
      export default {"../templates/application.js": __embroider_glob_0_0, "../templates/index.js": __embroider_glob_0_1};
      "
    `);
    expect(watchFiles).toContain(join(root, 'src'));
  });

  test('a ../ after the start is folded into the pattern', async () => {
    const root = project({
      ...TEMPLATES,
      'src/routes/index.js':
        "export default import.meta.glob('./../templates/*.js');\n",
    });

    const { code } = await transform(root, 'src/routes/index.js');

    expect(code).toMatchInlineSnapshot(`
      "export default {"../templates/application.js": () => import("../templates/application.js"), "../templates/index.js": () => import("../templates/index.js")};
      "
    `);
  });

  test('it runs after the other transforms, wherever it is listed', async () => {
    const root = project({
      ...TEMPLATES,
      'src/engine.js': 'export const modules = GLOB;\n',
    });

    const { code } = await transform(root, 'src/engine.js', {
      after: [
        {
          name: 'writes-the-glob',
          transform(source) {
            return source.replace(
              'GLOB',
              "import.meta.glob('./templates/*.js', { eager: true })"
            );
          },
        },
      ],
    });

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./templates/application.js";
      import * as __embroider_glob_0_1 from "./templates/index.js";
      export const modules = {"./templates/application.js": __embroider_glob_0_0, "./templates/index.js": __embroider_glob_0_1};
      "
    `);
  });

  test('matches keep their extension, whatever it is', async () => {
    const root = project({
      'src/components/a.gjs': 'export default "a";\n',
      'src/components/b.gts': 'export default "b";\n',
      'src/components/c.ts': 'export default "c";\n',
      'src/components/d.hbs': 'export default "d";\n',
      'src/engine.js':
        "export const modules = import.meta.glob('./components/*', { eager: true });\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./components/a.gjs";
      import * as __embroider_glob_0_1 from "./components/b.gts";
      import * as __embroider_glob_0_2 from "./components/c.ts";
      import * as __embroider_glob_0_3 from "./components/d.hbs";
      export const modules = {"./components/a.gjs": __embroider_glob_0_0, "./components/b.gts": __embroider_glob_0_1, "./components/c.ts": __embroider_glob_0_2, "./components/d.hbs": __embroider_glob_0_3};
      "
    `);
  });

  test('a brace pattern picks the extensions it lists', async () => {
    const root = project({
      'src/components/a.gjs': 'export default "a";\n',
      'src/components/b.gts': 'export default "b";\n',
      'src/components/c.ts': 'export default "c";\n',
      'src/engine.js':
        "export const modules = import.meta.glob('./components/*.{gjs,gts}');\n",
    });

    const { code } = await transform(root, 'src/engine.js');

    expect(code).toMatchInlineSnapshot(`
      "export const modules = {"./components/a.gjs": () => import("./components/a.gjs"), "./components/b.gts": () => import("./components/b.gts")};
      "
    `);
  });

  test('a .gts importer is expanded once its template is compiled', async () => {
    const root = project({
      'src/templates/application.gts': 'export default "application";\n',
      'src/templates/index.gts': 'export default "index";\n',
      'src/engine.gts': [
        "export const modules = import.meta.glob('./templates/*.gts', { eager: true });",
        'export default <template>engine</template>;',
        '',
      ].join('\n'),
    });

    const { code } = await transform(root, 'src/engine.gts', {
      after: [gjs()],
    });

    expect(code).toMatchInlineSnapshot(`
      "import * as __embroider_glob_0_0 from "./templates/application.gts";
      import * as __embroider_glob_0_1 from "./templates/index.gts";
      import { template as template_fd9b2463e5f141cfb5666b64daa1f11a } from "@ember/template-compiler";
      export const modules = {"./templates/application.gts": __embroider_glob_0_0, "./templates/index.gts": __embroider_glob_0_1};
      export default template_fd9b2463e5f141cfb5666b64daa1f11a(\`engine\`, {
          eval () {
              return eval(arguments[0]);
          }
      });
      "
    `);
  });

  describe('fails the build', () => {
    test.each([
      [
        'for a pattern that is not a literal',
        'import.meta.glob(pattern)',
        /the first argument must be a string literal or an array of string literals/,
      ],
      [
        'for an empty array of patterns',
        'import.meta.glob([])',
        /the array of patterns is empty/,
      ],
      [
        'for a pattern that is not relative',
        "import.meta.glob('/templates/*.js')",
        /"\/templates\/\*\.js" must be relative to the file, starting with \.\/ or \.\.\//,
      ],
      [
        'for a pattern that reaches outside srcDir',
        "import.meta.glob('../other-package/*.js')",
        /the patterns reach outside .*src/,
      ],
      [
        'for an unsupported option',
        "import.meta.glob('./templates/*.js', { query: '?raw' })",
        /the only supported options are a literal `eager` boolean and a literal `import` string/,
      ],
      [
        'for an option that is not a literal',
        "import.meta.glob('./templates/*.js', { eager: pattern === '' })",
        /the only supported options are a literal `eager` boolean and a literal `import` string/,
      ],
      [
        'for an import that is not a string',
        "import.meta.glob('./templates/*.js', { import: true })",
        /the only supported options are a literal `eager` boolean and a literal `import` string/,
      ],
      [
        'for spread options',
        "import.meta.glob('./templates/*.js', { ...{ eager: true } })",
        /the only supported options are a literal `eager` boolean and a literal `import` string/,
      ],
      [
        'for an import that is not an identifier',
        "import.meta.glob('./templates/*.js', { import: 'a-b' })",
        /`import` must be "\*" or an identifier, but got "a-b"/,
      ],
      [
        'for more than two arguments',
        "import.meta.glob('./templates/*.js', {}, {})",
        /expected at most two arguments/,
      ],
      [
        'for import.meta.glob that is not called',
        'import.meta.glob',
        /must be called directly, as import\.meta\.glob\(\.\.\.\)/,
      ],
    ])('%s', async (_, expression, message) => {
      const root = project({
        ...TEMPLATES,
        'other-package/index.js': 'export default "other";\n',
        'src/engine.js': `const pattern = './templates/*.js';\nexport default ${expression};\n`,
      });

      await expect(transform(root, 'src/engine.js')).rejects.toThrow(message);
    });

    test.each([['\0virtual'], ['virtual:registry']])(
      'in a module that is not a file (%j)',
      async (virtualId) => {
        const root = project(TEMPLATES);

        await expect(
          transform(root, 'src/engine.js', {
            input: 'virtual',
            before: [
              {
                name: 'virtual',
                resolveId(source) {
                  if (source === 'virtual') return virtualId;
                },
                load(id) {
                  if (id === virtualId) {
                    return "export default import.meta.glob('./templates/*.js');\n";
                  }
                },
              },
            ],
          })
        ).rejects.toThrow(/can't be expanded, because the module isn't a file/);
      }
    );
  });
});
