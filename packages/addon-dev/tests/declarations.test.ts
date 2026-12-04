import { describe, test, afterEach, expect } from 'vitest';

import rollupDeclarationsPlugin from '../src/rollup-declarations';
import { Project } from 'scenario-tester';
import { rollup, watch, type Plugin, type RollupWatcher } from 'rollup';
import { readFile } from 'fs-extra';
import { join } from 'path';

const projectBoilerplate = {
  'tsconfig.json': JSON.stringify({
    include: ['src/**/*'],
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      declaration: true,
      declarationDir: 'declarations',
      emitDeclarationOnly: true,
      rootDir: './src',
      allowImportingTsExtensions: true,
    },
    glint: {
      environment: ['ember-loose', 'ember-template-imports'],
    },
  }),
};

async function generateGlintV1Project(src: {}): Promise<Project> {
  const project = new Project('my-addon', {
    files: {
      ...projectBoilerplate,
      src,
    },
  });
  project.linkDevDependency('typescript', { baseDir: __dirname });
  project.linkDevDependency('@glint/core', { baseDir: __dirname });
  project.linkDevDependency('@glint/template', { baseDir: __dirname });
  project.linkDevDependency('@glint/environment-ember-loose', {
    baseDir: __dirname,
  });
  project.linkDevDependency('@glint/environment-ember-template-imports', {
    baseDir: __dirname,
  });

  await project.write();

  return project;
}

async function generateGlintV2Project(src: {}): Promise<Project> {
  const project = new Project('my-addon', {
    files: {
      ...projectBoilerplate,
      src,
    },
  });
  project.linkDevDependency('typescript', { baseDir: __dirname });
  project.linkDevDependency('@glint/ember-tsc', { baseDir: __dirname });
  project.linkDevDependency('@glint/template', { baseDir: __dirname });
  project.linkDevDependency('@glint/tsserver-plugin', { baseDir: __dirname });

  await project.write();

  return project;
}

// A stand-in type-check that is killed before it can exit
const KILLED_COMMAND = 'node killed.js';

async function generateKilledProject(): Promise<Project> {
  const project = new Project('my-addon', {
    files: {
      ...projectBoilerplate,
      'killed.js': "process.kill(process.pid, 'SIGKILL');",
      src: { 'index.ts': 'export default 123;' },
    },
  });

  await project.write();

  return project;
}

// Runs one build in watch mode and returns its warnings
async function runRollupWatch(dir: string, plugin: Plugin) {
  const currentDir = process.cwd();
  process.chdir(dir);

  let watcher: RollupWatcher | undefined;
  const warnings: string[] = [];
  try {
    watcher = watch({
      input: './src/index.ts',
      plugins: [plugin],
      output: { format: 'esm', dir: 'dist' },
      onwarn: (warning) => warnings.push(warning.message),
    });

    await new Promise<void>((resolve, reject) => {
      watcher!.on('event', (event) => {
        if (event.code === 'END') resolve();
        if (event.code === 'ERROR') reject(event.error);
      });
    });
  } finally {
    await watcher?.close();
    process.chdir(currentDir);
  }

  return warnings;
}

async function runRollup(dir: string, rollupOptions = {}) {
  const currentDir = process.cwd();
  process.chdir(dir);

  try {
    const bundle = await rollup({
      input: './src/index.ts',
      plugins: [rollupDeclarationsPlugin('declarations')],
      ...rollupOptions,
    });

    await bundle.write({ format: 'esm', dir: 'dist' });
  } finally {
    process.chdir(currentDir);
  }
}

/**
 * Each test runs glint over a new project.
 * That takes about 1.5 seconds locally and more than 5 seconds on slow CI runners.
 */
describe('declarations', { timeout: 30_000 }, function () {
  let project: Project | null;

  afterEach(() => {
    project?.dispose();
    project = null;
  });

  describe('glint not present', function () {
    test('it errors without glint present', async function () {});
  });

  describe('glint v1', function () {
    test('it generates dts output', async function () {
      project = await generateGlintV1Project({
        'index.ts': 'export default 123',
      });

      await runRollup(project.baseDir);

      expect(
        await readFile(join(project.baseDir, 'declarations/index.d.ts'), {
          encoding: 'utf8',
        })
      ).toContain('export default');
    });

    test('it has correct imports', async function () {
      project = await generateGlintV1Project({
        'index.ts': `
        import foo from './foo.gts';
        import bar from './bar.gts';
        import baz from './baz.ts';
        export { foo, bar, baz };

        export class Foo {
          bar = import('./bar.gts')
        }
      `,
        'foo.gts': 'export default 123',
        'bar.gts': 'export default 234',
        'baz.ts': 'export default 345',
      });

      await runRollup(project.baseDir);

      const output = await readFile(
        join(project.baseDir, 'declarations/index.d.ts'),
        {
          encoding: 'utf8',
        }
      );

      expect(output).toContain(`import foo from './foo';`);
      expect(output).toContain(`import bar from './bar';`);
      expect(output).toContain(`import baz from './baz.ts';`);
      expect(output).toContain(`import('./bar')`);
    });
  });

  describe('glint v2', function () {
    test('it generates dts output', async function () {
      project = await generateGlintV2Project({
        'index.ts': 'export default 123',
      });

      await runRollup(project.baseDir);

      expect(
        await readFile(join(project.baseDir, 'declarations/index.d.ts'), {
          encoding: 'utf8',
        })
      ).toContain('export default');
    });

    test('it has correct imports', async function () {
      project = await generateGlintV2Project({
        'index.ts': `
        import foo from './foo.gts';
        import bar from './bar.gts';
        import baz from './baz.ts';
        export { foo, bar, baz };

        export class Foo {
          bar = import('./bar.gts')
        }
      `,
        'foo.gts': 'export default 123',
        'bar.gts': 'export default 234',
        'baz.ts': 'export default 345',
      });

      await runRollup(project.baseDir);

      const output = await readFile(
        join(project.baseDir, 'declarations/index.d.ts'),
        {
          encoding: 'utf8',
        }
      );

      expect(output).toContain(`import foo from './foo';`);
      expect(output).toContain(`import bar from './bar';`);
      expect(output).toContain(`import baz from './baz.ts';`);
      expect(output).toContain(`import('./bar')`);
    });
  });

  describe('a type-check without an exit code', function () {
    function build(command: string, ...plugins: Plugin[]) {
      return runRollup(project!.baseDir, {
        plugins: [
          rollupDeclarationsPlugin('declarations', command),
          ...plugins,
        ],
      });
    }

    test('being killed by a signal fails the build', async function () {
      project = await generateKilledProject();

      await expect(build(KILLED_COMMAND)).rejects.toThrow(
        'Failed to generate declarations'
      );
    });

    test('failing to spawn fails the build', async function () {
      project = await generateKilledProject();

      await expect(build('no-such-type-checker')).rejects.toThrow(
        'Failed to generate declarations'
      );
    });

    test('failing before rollup writes the bundle is not an unhandled rejection', async function () {
      project = await generateKilledProject();

      // keeps rollup busy until well after the command has failed
      const slow: Plugin = {
        name: 'slow',
        transform: () =>
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      };

      await expect(build('no-such-type-checker', slow)).rejects.toThrow(
        'Failed to generate declarations'
      );
    });

    test('is a warning in watch mode', async function () {
      project = await generateKilledProject();

      const warnings = await runRollupWatch(
        project.baseDir,
        rollupDeclarationsPlugin('declarations', KILLED_COMMAND)
      );

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('SIGKILL');
    });
  });
});
