import { appScenarios, baseV2Addon } from './scenarios';
import { Project } from 'scenario-tester';
import type { PreparedApp, Scenarios } from 'scenario-tester';
import QUnit from 'qunit';
import { readdirSync, readFileSync } from 'fs-extra';
import { join } from 'path';
import { setupViteDevServer } from './helpers';

const { module: Qmodule, test } = QUnit;

// These cover every common way a JSON file ends up in a Vite-built Ember app.
// The dev-server half guards against
// https://github.com/embroider-build/embroider/issues/2864, where the app's
// own babel plugin (configured with `extensions`) was handed raw JSON files
// from dependencies while Vite's dependency optimizer was prebundling them.
// #2864 only affects Rolldown (Vite 8), which parses JSON itself after the
// transform hooks run. Vite 7 runs the same scenarios as a baseline.
function viteMatrix(scenarios: Scenarios) {
  return scenarios.expand({
    'vite-7.x': app => {
      app.linkDevDependency('vite', { resolveName: 'vite-7', baseDir: __dirname });
    },
    'vite-rolldown': app => {
      app.linkDevDependency('vite', { resolveName: 'vite-8', baseDir: __dirname });
    },
  });
}

viteMatrix(appScenarios)
  .map('vite-json-imports', project => {
    // for running the browser tests against `vite dev`
    project.linkDevDependency('testem', { baseDir: __dirname });
    project.linkDevDependency('@embroider/test-support', { baseDir: __dirname });

    // 1. a CommonJS dependency that require()s JSON, like mime-db
    let cjsDep = new Project('json-cjs-dep', '1.0.0', {
      files: {
        'index.js': `
          module.exports = {
            object: require('./db.json'),
            array: require('./list.json'),
          };
        `,
        'db.json': JSON.stringify({ 'text/plain': { extensions: ['txt'] } }),
        'list.json': JSON.stringify(['cjs-one', 'cjs-two']),
      },
    });
    project.addDevDependency(cjsDep);

    // 2 & 3. an ESM dependency that imports JSON, with and without an import attribute
    let esmDep = new Project('json-esm-dep', '1.0.0', {
      files: {
        'index.js': `
          import data from './data.json';
          import list from './list.json';
          import attrData from './attr-data.json' with { type: 'json' };
          import attrList from './attr-list.json' with { type: 'json' };
          export { data, list, attrData, attrList };
        `,
        'data.json': JSON.stringify({ name: 'esm-plain' }),
        'list.json': JSON.stringify(['esm-plain-one', 'esm-plain-two']),
        'attr-data.json': JSON.stringify({ name: 'esm-attr' }),
        'attr-list.json': JSON.stringify(['esm-attr-one', 'esm-attr-two']),
      },
    });
    esmDep.pkg.type = 'module';
    esmDep.pkg.exports = { '.': './index.js' };
    project.addDevDependency(esmDep);

    // the deprecated `assert` syntax, which Babel 7 only parses with a plugin
    let assertDep = new Project('json-assert-dep', '1.0.0', {
      files: {
        'index.js': `
          import data from './data.json' assert { type: 'json' };
          import list from './list.json' assert { type: 'json' };
          export { data, list };
        `,
        'data.json': JSON.stringify({ name: 'esm-assert' }),
        'list.json': JSON.stringify(['esm-assert-one', 'esm-assert-two']),
      },
    });
    assertDep.pkg.type = 'module';
    assertDep.pkg.exports = { '.': './index.js' };
    project.addDevDependency(assertDep);
    project.files['babel.config.cjs'] = (project.files['babel.config.cjs'] as string).replace(
      'generatorOpts: {',
      `parserOpts: { plugins: ['deprecatedImportAssert'] },\n  generatorOpts: {`
    );

    // 4. a v2 addon whose own published modules import JSON
    let addon = baseV2Addon();
    addon.pkg.name = 'json-v2-addon';
    addon.mergeFiles({
      'data.js': `
        import data from './data.json';
        import list from './list.json';
        import attrData from './attr-data.json' with { type: 'json' };
        import attrList from './attr-list.json' with { type: 'json' };
        export { data, list, attrData, attrList };
      `,
      'data.json': JSON.stringify({ name: 'addon-plain' }),
      'list.json': JSON.stringify(['addon-plain-one', 'addon-plain-two']),
      'attr-data.json': JSON.stringify({ name: 'addon-attr' }),
      'attr-list.json': JSON.stringify(['addon-attr-one', 'addon-attr-two']),
    });
    project.addDevDependency(addon);

    project.mergeFiles({
      // 5. the app's own JSON
      app: {
        'own-data.json': JSON.stringify({ name: 'app-plain' }),
        'own-list.json': JSON.stringify(['app-plain-one', 'app-plain-two']),
        'own-attr-data.json': JSON.stringify({ name: 'app-attr' }),
        'own-attr-list.json': JSON.stringify(['app-attr-one', 'app-attr-two']),
        'own-json.js': `
          import data from './own-data.json';
          import list from './own-list.json';
          import attrData from './own-attr-data.json' with { type: 'json' };
          import attrList from './own-attr-list.json' with { type: 'json' };
          export { data, list, attrData, attrList };
        `,
      },
      tests: {
        unit: {
          'json-imports-test.js': `
            import { module, test } from 'qunit';
            import cjs from 'json-cjs-dep';
            import * as esm from 'json-esm-dep';
            import * as assertDep from 'json-assert-dep';
            import * as addon from 'json-v2-addon/data.js';
            import * as own from 'app-template/own-json';

            module('Unit | json imports', function () {
              test('commonjs dependency requiring json', function (assert) {
                assert.deepEqual(cjs.object, { 'text/plain': { extensions: ['txt'] } });
                assert.deepEqual(cjs.array, ['cjs-one', 'cjs-two']);
              });

              test('esm dependency importing json', function (assert) {
                assert.deepEqual(esm.data, { name: 'esm-plain' });
                assert.deepEqual(esm.list, ['esm-plain-one', 'esm-plain-two']);
              });

              test('esm dependency importing json with an import attribute', function (assert) {
                assert.deepEqual(esm.attrData, { name: 'esm-attr' });
                assert.deepEqual(esm.attrList, ['esm-attr-one', 'esm-attr-two']);
              });

              test('esm dependency importing json with the deprecated assert syntax', function (assert) {
                assert.deepEqual(assertDep.data, { name: 'esm-assert' });
                assert.deepEqual(assertDep.list, ['esm-assert-one', 'esm-assert-two']);
              });

              test('v2 addon importing json', function (assert) {
                assert.deepEqual(addon.data, { name: 'addon-plain' });
                assert.deepEqual(addon.list, ['addon-plain-one', 'addon-plain-two']);
              });

              test('v2 addon importing json with an import attribute', function (assert) {
                assert.deepEqual(addon.attrData, { name: 'addon-attr' });
                assert.deepEqual(addon.attrList, ['addon-attr-one', 'addon-attr-two']);
              });

              test('app importing its own json', function (assert) {
                assert.deepEqual(own.data, { name: 'app-plain' });
                assert.deepEqual(own.list, ['app-plain-one', 'app-plain-two']);
              });

              test('app importing its own json with an import attribute', function (assert) {
                assert.deepEqual(own.attrData, { name: 'app-attr' });
                assert.deepEqual(own.attrList, ['app-attr-one', 'app-attr-two']);
              });
            });
          `,
        },
      },
      'testem-dev.js': `
        'use strict';

        module.exports = {
          test_page: '/tests?hidepassed',
          disable_watching: true,
          launch_in_ci: ['Chrome'],
          launch_in_dev: ['Chrome'],
          browser_start_timeout: 120,
          browser_args: {
            Chrome: {
              ci: [
                // --no-sandbox is needed when running Chrome inside a container
                process.env.CI ? '--no-sandbox' : null,
                '--headless',
                '--disable-dev-shm-usage',
                '--disable-software-rasterizer',
                '--mute-audio',
                '--remote-debugging-port=0',
                '--window-size=1440,900',
              ].filter(Boolean),
            },
          },
          middleware: [
            require('@embroider/test-support/testem-proxy').testemProxy('http://localhost:4200', '/')
          ],
        };
      `,
    });
  })
  .forEachScenario(scenario => {
    Qmodule(scenario.name, function (hooks) {
      let app: PreparedApp;

      hooks.before(async () => {
        app = await scenario.prepare();
      });

      test(`pnpm test:ember`, async function (assert) {
        assert.timeout(5 * 60 * 1000);
        let result = await app.execute('pnpm test:ember');
        assert.equal(result.exitCode, 0, result.output);
        assert.ok(result.output.includes('commonjs dependency requiring json'), 'ran the json tests');
      });

      Qmodule('vite dev', function (hooks) {
        // --force so the dependency optimizer always runs from scratch
        setupViteDevServer(hooks, () => app, { viteArgs: ['--force'], rewriteProxy: { testemFile: 'testem-dev.js' } });

        test('run the json tests against vite dev', async function (assert) {
          assert.timeout(5 * 60 * 1000);
          let result = await app.execute('pnpm testem --file testem-dev.js ci');
          assert.equal(result.exitCode, 0, result.output);
          assert.ok(result.output.includes('commonjs dependency requiring json'), 'ran the json tests');

          // The browser run above made the optimizer prebundle the dependencies.
          let depsDir = join(app.dir, 'node_modules', '.vite', 'deps');
          let bundled = readdirSync(depsDir)
            .filter(f => f.endsWith('.js'))
            .map(f => readFileSync(join(depsDir, f), 'utf8'))
            .join('\n');
          for (let value of [
            'text/plain',
            'cjs-one',
            'esm-plain-one',
            'esm-attr-one',
            'addon-plain-one',
            'addon-attr-one',
          ]) {
            assert.ok(bundled.includes(value), `optimized dependencies contain ${value}`);
          }
        });
      });
    });
  });
