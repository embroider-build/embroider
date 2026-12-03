import { baseV2Addon, tsAppScenarios } from './scenarios';
import type { PreparedApp } from 'scenario-tester';
import QUnit from 'qunit';
import { setupViteDevServer } from './helpers';

const { module: Qmodule, test } = QUnit;

tsAppScenarios
  .only('lts_6_12')
  .expand({
    // Dependency optimization via esbuild
    'vite-7.x': app => {
      app.linkDevDependency('vite', { resolveName: 'vite-7', baseDir: __dirname });
    },
    // Dependency optimization via rolldown
    'vite-rolldown': app => {
      app.linkDevDependency('vite', { resolveName: 'vite-8', baseDir: __dirname });
    },
  })
  .map('vite-virtual-module', app => {
    let addon = baseV2Addon();
    addon.pkg.name = 'virtual-consumer';
    addon.mergeFiles({
      'greeting.js': `
        import greeting from 'virtual:greeting';
        export default greeting;
      `,
    });
    app.addDevDependency(addon);

    // These run the test suite in the browser against "vite dev", which
    // serves the optimized copy of the addon.
    app.linkDevDependency('testem', { baseDir: __dirname });
    app.linkDevDependency('@embroider/test-support', { baseDir: __dirname });

    app.mergeFiles({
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
      'vite.config.mjs': `
        import { defineConfig } from 'vite';
        import { extensions, classicEmberSupport, ember } from '@embroider/vite';
        import { babel } from '@rollup/plugin-babel';

        function greetingPlugin() {
          const id = 'virtual:greeting';
          const resolvedId = '\\0' + id;
          return {
            name: 'greeting',
            resolveId(source) {
              if (source === id) {
                return resolvedId;
              }
            },
            load(source) {
              if (source === resolvedId) {
                return 'export default "hello from a virtual module";';
              }
            },
          };
        }

        export default defineConfig({
          plugins: [
            greetingPlugin(),
            classicEmberSupport(),
            ember(),
            babel({
              babelHelpers: 'runtime',
              extensions,
            }),
          ],
        });
      `,
      tests: {
        unit: {
          'virtual-module-test.js': `
            import { module, test } from 'qunit';
            import greeting from 'virtual-consumer/greeting.js';

            module('Unit | virtual module from a v2 addon', function () {
              test('the addon can import a virtual module', function (assert) {
                assert.strictEqual(greeting, 'hello from a virtual module');
              });
            });
          `,
        },
      },
    });
  })
  .forEachScenario(scenario => {
    Qmodule(scenario.name, function (hooks) {
      let app: PreparedApp;

      hooks.before(async () => {
        app = await scenario.prepare();
      });

      test('dep optimizer accepts the virtual import in the addon', async function (assert) {
        let result = await app.execute('pnpm vite optimize --force', {
          env: {
            EMBROIDER_VITE_COMMAND: 'build',
          },
        });
        assert.equal(result.exitCode, 0, result.output);
      });

      test('pnpm test:ember', async function (assert) {
        let result = await app.execute('pnpm test:ember');
        assert.equal(result.exitCode, 0, result.output);
        assert.ok(result.output.includes('the addon can import a virtual module'), result.output);
      });

      Qmodule('vite dev', function (hooks) {
        setupViteDevServer(hooks, () => app, { viteArgs: ['--force'], rewriteProxy: { testemFile: 'testem-dev.js' } });

        test('run test suite against vite dev', async function (assert) {
          let result = await app.execute('pnpm testem --file testem-dev.js ci');
          assert.equal(result.exitCode, 0, result.output);
          assert.ok(result.output.includes('the addon can import a virtual module'), result.output);
        });
      });
    });
  });
