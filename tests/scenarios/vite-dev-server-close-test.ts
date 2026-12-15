import { appScenarios } from './scenarios';
import type { PreparedApp } from 'scenario-tester';
import QUnit from 'qunit';
import execa from 'execa';

const { module: Qmodule, test } = QUnit;

let app = appScenarios.only('canary').map('vite-dev-server-close', project => {
  project.mergeFiles({
    // Tools like vitest's browser mode run a dev server in-process and expect
    // their own process to exit once they close it. The unref'd timer can only
    // fire if something else is still keeping the process alive.
    'close-dev-server.mjs': `
      import { createServer } from 'vite';

      let server = await createServer({ clearScreen: false, server: { port: 0 } });
      await server.listen();
      await server.close();

      setTimeout(() => {
        console.error('process is still running 10s after the dev server closed');
        process.exit(1);
      }, 10000).unref();
    `,
  });
});

app.forEachScenario(scenario => {
  Qmodule(scenario.name, function (hooks) {
    let app: PreparedApp;

    hooks.before(async () => {
      app = await scenario.prepare();
    });

    test('the process exits after it closes its dev server', async function (assert) {
      let result = await execa('node', ['close-dev-server.mjs'], { cwd: app.dir, all: true, reject: false });

      assert.strictEqual(result.exitCode, 0, result.all);
    });
  });
});
