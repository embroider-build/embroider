import { throwOnWarnings } from '@embroider/core';
import type { PreparedApp } from 'scenario-tester';
import CommandWatcher from './helpers/command-watcher';
import { appScenarios, baseV2Addon } from './scenarios';
import fetch from 'node-fetch';
import QUnit from 'qunit';
import { setupAuditTest } from '@embroider/test-support/audit-assertions';
const { module: Qmodule, test } = QUnit;

// A v2 ember-cli-fastboot addon gives the app no _fastboot_ directory.
appScenarios
  .map('compat-v2-fastboot-addon', app => {
    let fastboot = baseV2Addon();
    fastboot.name = 'ember-cli-fastboot';
    app.addDevDependency(fastboot);
  })
  .forEachScenario(function (scenario) {
    Qmodule(scenario.name, function (hooks) {
      throwOnWarnings(hooks);

      let app: PreparedApp;
      let server: CommandWatcher;
      let appURL: string;

      hooks.before(async () => {
        app = await scenario.prepare();
        server = CommandWatcher.launch('vite', ['--clearScreen', 'false'], { cwd: app.dir });
        [, appURL] = await server.waitFor(/Local:\s+(https?:\/\/.*)\//g);
      });

      hooks.after(async () => {
        await server?.shutdown();
      });

      let expectAudit = setupAuditTest(hooks, () => ({
        appURL,
        startingFrom: ['index.html'],
        fetch: fetch as unknown as typeof globalThis.fetch,
      }));

      test('the entrypoint builds without a _fastboot_ directory', function (assert) {
        expectAudit
          .module('./index.html')
          .resolves(/\/index.html.*/)
          .toModule()
          .resolves(/\/app\.js.*/)
          .toModule()
          .resolves(/.*\/-embroider-entrypoint.js/)
          .toModule()
          .withContents(content => {
            assert.ok(/"app-template\/router"/.test(content), 'the app modules are in the entrypoint');
            assert.ok(/exportFastbootModules/.test(content), 'the entrypoint has the fastboot part');
            return true;
          });
      });
    });
  });
