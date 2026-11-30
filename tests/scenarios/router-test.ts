import { tsAppScenarios, tsAppClassicScenarios, isUsingQunit9 } from './scenarios';
import type { PreparedApp, Project } from 'scenario-tester';
import QUnit from 'qunit';

const { module: Qmodule, test } = QUnit;

function setupScenario(project: Project) {
  // not strictly needed in the embroider case, but needed in the classic
  // case.
  project.linkDevDependency('@embroider/macros', { baseDir: __dirname });

  project.mergeFiles({
    'ember-cli-build.js': `
      'use strict';

      const EmberApp = require('ember-cli/lib/broccoli/ember-app');
      const { compatBuild } = require('@embroider/compat');

      module.exports = async function (defaults) {
        const { buildOnce } = await import('@embroider/vite');
        const app = new EmberApp(defaults, {
            'ember-cli-babel': {
              enableTypeScriptTransform: true,
            },
            '@embroider/macros': {
              setOwnConfig: {
                expectClassic: process.env.EMBROIDER_TEST_SETUP_FORCE === 'classic'
              }
            }
          });

        return compatBuild(app, buildOnce, { splitAtRoutes: ['split-me'] });
      };
    `,
    app: {
      components: {
        'used-in-child.hbs': `
            <div data-test-used-in-child>This is the used-in-child component</div>
          `,
      },
      controllers: {
        'split-me.js': `
            import Controller from '@ember/controller';
            import { tracked } from '@glimmer/tracking';
            export default class SplitMeController extends Controller {
              queryParams = ['name'];

              @tracked name;

              updateName = (event) => {
                this.name = event.target.value;
              }
            }
          `,
        'split-me': {
          'child.ts': `
              import Controller from '@ember/controller';
              export default class SplitMeChildController extends Controller {}
            `,
        },
      },
      routes: {
        'split-me.ts': `
            import Route from '@ember/routing/route';
            export default class SplitMeRoute extends Route {}
          `,
        'split-me': {
          'child.ts': `
              import Route from '@ember/routing/route';
              export default class SplitMeChildRoute extends Route {}
            `,
          'index.ts': `
              import Route from '@ember/routing/route';
              export default class SplitMeIndexRoute extends Route {}
            `,
        },
        'slow.ts': `
          import Route from "@ember/routing/route";
          export default class SlowRoute extends Route {
            async model() {
              return await new Promise((resolve) => {
                (globalThis as any).resolveSlowRoute = resolve;
              });
            }
          }
        `,
      },
      templates: {
        'application.hbs': `
            {{page-title 'Router Tests'}}

            <h2 id='title'>Welcome to Ember</h2>

            <LinkTo @route='index' data-test-index-link>Index</LinkTo>
            <LinkTo @route='split-me' data-test-split-me-link>Split Index</LinkTo>
            <LinkTo @route='split-me.child' data-test-split-me-child-link>Split Child</LinkTo>

            {{outlet}}
          `,
        'split-me.hbs': `{{outlet}}
                        <label for="name-input">Enter name to update query params</label>
                        <input id="name-input" type="text" value={{this.name}} {{on "change" this.updateName}} />`,
        'split-me': {
          'child.hbs': `<UsedInChild />`,
          'index.hbs': `<div data-test-split-me-index>This is the split-me/index.</div>`,
        },
        'slow.hbs': `<div data-slow>{{@model.message}}</div>`,
        'slow-loading.hbs': `<div data-loading>loading</div>`,
      },
      'router.ts': `
          import EmberRouter from '@embroider/router';
          import config from 'ts-app-template/config/environment';

          export default class Router extends EmberRouter {
            location = config.locationType;
            rootURL = config.rootURL;
          }

          Router.map(function () {
            this.route('split-me', function () {
              this.route('child');
            });
            this.route('slow');
          });
        `,
    },
    tests: {
      acceptance: {
        'lazy-routes-test.ts': `
          import { module, test, only } from "qunit";
          import {
            click,
            currentURL,
            fillIn,
            getSettledState,
            resetOnerror,
            waitFor,
            waitUntil,
            setupOnerror,
            visit,
          } from "@ember/test-helpers";
          import { setupApplicationTest } from "ember-qunit";
          import { hbs } from "ember-cli-htmlbars";
          import Route from "@ember/routing/route";
          import { action } from "@ember/object";
          import { getGlobalConfig, getOwnConfig } from "@embroider/macros";
          import type Resolver from "ember-resolver";

          declare global {
            interface Assert {
              containerHas(name: string, message?: string): void;
              containerDoesNotHave(name: string, message?: string): void;
            }
          }

          module("Acceptance | lazy routes", function (hooks) {
            setupApplicationTest(hooks);

            hooks.beforeEach(function (assert) {
              // these assertions cannot do owner.lookup(name) because that permanently
              // caches its result in the Registry, which is shared between tests.

              assert.containerHas = (name: \`\${string}:\${string}\`, message?: string) => {
                let resolver = this.owner.lookup("resolver:current") as Resolver;
                assert.ok(Boolean(resolver.resolve(name)), message);
              };

              assert.containerDoesNotHave = (
                name: \`\${string}:\${string}\`,
                message?: string,
              ) => {
                let resolver = this.owner.lookup("resolver:current") as Resolver;
                assert.notOk(Boolean(resolver.resolve(name)), message);
              };
            });

            if (getOwnConfig<{ expectClassic: boolean }>().expectClassic) {
              test("lazy routes present", async function (assert) {
                await visit("/");
                assert.containerHas(
                  "controller:split-me",
                  "classic build has controller",
                );
                assert.containerHas("route:split-me", "classic build has route");
                assert.containerHas("template:split-me", "classic build has template");
                assert.containerHas(
                  "controller:split-me/child",
                  "classic build has child controller",
                );
                assert.containerHas(
                  "route:split-me/child",
                  "classic build has child route",
                );
                assert.containerHas(
                  "template:split-me/child",
                  "classic build has child template",
                );
                assert.containerHas(
                  "component:used-in-child",
                  "classic build has all components",
                );
              });
            } else {
              test("lazy routes not yet present", async function (assert) {
                await visit("/");
                assert.containerDoesNotHave("controller:split-me", "controller is lazy");
                assert.containerDoesNotHave("route:split-me", "route is lazy");
                assert.containerDoesNotHave("template:split-me", "template is lazy");
                assert.containerDoesNotHave(
                  "controller:split-me/child",
                  "child controller is lazy",
                );
                assert.containerDoesNotHave(
                  "route:split-me/child",
                  "child route is lazy",
                );
                assert.containerDoesNotHave(
                  "template:split-me/child",
                  "child template is lazy",
                );
              });
            }

            if (getOwnConfig<{ expectClassic: boolean }>().expectClassic) {
              test("classic builds can not see @embroider/core config", async function (assert) {
                let config = getGlobalConfig<{ "@embroider/core"?: { active: true } }>()[
                  "@embroider/core"
                ];
                assert.strictEqual(
                  config,
                  undefined,
                  "expected no embroider core config",
                );
              });
            } else {
              test("can see @embroider/core config", async function (assert) {
                let config = getGlobalConfig<{ "@embroider/core"?: { active: true } }>()[
                  "@embroider/core"
                ];
                assert.true(config!.active, "expected to see active @embroider/core");
              });
            }

            test("can enter a lazy route", async function (assert) {
              await visit("/split-me");
              assert.ok(
                document.querySelector("[data-test-split-me-index]"),
                "split-me/index rendered",
              );
            });

            test("can enter a child of a lazy route", async function (assert) {
              await visit("/split-me/child");
              assert.ok(
                document.querySelector("[data-test-used-in-child]"),
                "split-me/child rendered",
              );
            });

            if (!getOwnConfig<{ expectClassic: boolean }>().expectClassic) {
              test("can enter a lazy route after its bundle failed to load", async function (assert) {
                let bundles = (globalThis as any)._embroiderRouteBundles_ as {
                  names: string[];
                  load: () => Promise<unknown>;
                }[];
                let bundle = bundles.find((b) => b.names.includes("split-me"))!;
                let load = bundle.load;
                bundle.load = () => {
                  bundle.load = load;
                  return Promise.reject(new Error("bundle failed to load"));
                };
                // Every route in the bundle fails with it, and Ember reports
                // the ones the transition doesn't wait for through onerror.
                setupOnerror((error) => {
                  if ((error as Error).message !== "bundle failed to load") throw error;
                });

                try {
                  await assert.rejects(visit("/split-me"), /bundle failed to load/);
                  assert.false(
                    getSettledState().hasPendingWaiters,
                    "the failed load leaves no pending waiter",
                  );

                  await visit("/split-me");
                  assert.ok(
                    document.querySelector("[data-test-split-me-index]"),
                    "split-me/index rendered",
                  );
                } finally {
                  bundle.load = load;
                  resetOnerror();
                }
              });

              module("while a bundle loads", function (hooks) {
                let loadingOrigins: (string | undefined)[] = [];
                class ApplicationRoute extends Route {
                  @action loading(_transition: unknown, originRoute?: Route) {
                    loadingOrigins.push(originRoute?.routeName);
                    return true;
                  }
                }

                // Only here: an app-wide loading template also shows while the
                // app boots, which changes what the failed-load test above sees.
                hooks.beforeEach(function () {
                  loadingOrigins = [];
                  this.owner.register("route:application", ApplicationRoute);
                  this.owner.register(
                    "template:loading",
                    hbs\`<div data-test-app-loading>loading the route</div>\`,
                  );
                });

                let splitMeBundle = () =>
                  ((globalThis as any)._embroiderRouteBundles_ as {
                    names: string[];
                    load: () => Promise<unknown>;
                  }[]).find((b) => b.names.includes("split-me"))!;

                // Holds the split-me bundle's next load until release() is called.
                let holdSplitMe = () => {
                  let bundle = splitMeBundle();
                  let load = bundle.load;
                  let release!: () => void;
                  let gate = new Promise<void>((resolve) => (release = resolve));
                  // Always release, or the router's waiter blocks later tests.
                  let held = { started: false, release, restore: () => { release(); bundle.load = load; } };
                  bundle.load = () => {
                    held.started = true;
                    bundle.load = load;
                    return gate.then(() => load());
                  };
                  return held;
                };

                test("a slow bundle shows the nearest loading template", async function (assert) {
                  await visit("/");
                  let held = holdSplitMe();
                  try {
                    let visiting = visit("/split-me");
                    await waitFor("[data-test-app-loading]");
                    assert.ok(true, "the loading template shows while the bundle downloads");
                    assert.deepEqual(
                      loadingOrigins,
                      ["application"],
                      "loading actions run once, from the closest route that has loaded",
                    );

                    held.release();
                    await visiting;
                    assert.notOk(document.querySelector("[data-test-app-loading]"), "and goes away");
                    assert.ok(
                      document.querySelector("[data-test-split-me-index]"),
                      "split-me/index rendered",
                    );
                  } finally {
                    held.restore();
                  }
                });

                test("a bundle that loads quickly doesn't flash the loading template", async function (assert) {
                  await visit("/");
                  await splitMeBundle().load();

                  let seen = false;
                  let observer = new MutationObserver(() => {
                    seen ||= Boolean(document.querySelector("[data-test-app-loading]"));
                  });
                  observer.observe(document.body, { childList: true, subtree: true });
                  await visit("/split-me");
                  observer.disconnect();

                  assert.false(seen, "no loading template");
                  assert.ok(document.querySelector("[data-test-split-me-index]"), "split-me/index rendered");
                });

                test("a slow bundle that fails can be retried", async function (assert) {
                  await visit("/");
                  let bundle = splitMeBundle();
                  let load = bundle.load;
                  bundle.load = () => {
                    bundle.load = load;
                    return new Promise((_, reject) =>
                      setTimeout(() => reject(new Error("bundle failed to load")), 250),
                    );
                  };
                  setupOnerror((error) => {
                    if ((error as Error).message !== "bundle failed to load") throw error;
                  });

                  try {
                    let visiting = visit("/split-me");
                    await waitFor("[data-test-app-loading]");
                    await assert.rejects(visiting, /bundle failed to load/);

                    await visit("/split-me");
                    assert.ok(
                      document.querySelector("[data-test-split-me-index]"),
                      "split-me/index rendered",
                    );
                  } finally {
                    bundle.load = load;
                    resetOnerror();
                  }
                });

                test("a transition that replaces the one waiting on the bundle doesn't get its loading state", async function (this: { owner: any }, assert) {
                  await visit("/");
                  let held = holdSplitMe();
                  try {
                    (this.owner.lookup("service:router") as any).transitionTo("split-me").catch(() => {});
                    await waitUntil(() => held.started);
                    let visiting = visit("/slow");
                    await waitFor("[data-loading]");
                    await new Promise((resolve) => setTimeout(resolve, 250));
                    assert.deepEqual(loadingOrigins, ["slow"], "only Ember's own loading event for the slow route");
                    assert.notOk(document.querySelector("[data-test-app-loading]"), "no loading template for the bundle");

                    // visit() waits for the bundle's test waiter too.
                    held.release();
                    (globalThis as any).resolveSlowRoute({ message: "done" });
                    await visiting;
                    assert.ok(document.querySelector("[data-slow]"), "the slow route rendered");
                  } finally {
                    held.restore();
                  }
                });

                test("a transition into a bundle that is already downloading shows the loading template", async function (this: { owner: any }, assert) {
                  await visit("/");
                  let held = holdSplitMe();
                  try {
                    // Starts the download outside a transition, as a LinkTo's active check can.
                    (this.owner.lookup("router:main") as any)._routerMicrolib.getRoute("split-me");
                    await new Promise((resolve) => setTimeout(resolve, 150));

                    let visiting = visit("/split-me");
                    await waitFor("[data-test-app-loading]");
                    assert.ok(true, "the loading template shows");

                    held.release();
                    await visiting;
                    assert.ok(document.querySelector("[data-test-split-me-index]"), "split-me/index rendered");
                  } finally {
                    held.restore();
                  }
                });

                test("bundleLoadingDelay = null turns the loading state off", async function (this: { owner: any }, assert) {
                  await visit("/");
                  (this.owner.lookup("router:main") as any).bundleLoadingDelay = null;
                  let held = holdSplitMe();
                  try {
                    let visiting = visit("/split-me");
                    await new Promise((resolve) => setTimeout(resolve, 200));
                    assert.notOk(document.querySelector("[data-test-app-loading]"), "no loading template");

                    held.release();
                    await visiting;
                    assert.ok(document.querySelector("[data-test-split-me-index]"), "split-me/index rendered");
                  } finally {
                    held.restore();
                  }
                });
              });
            }
          });
          module("Acceptance | lazy routes query params", function (hooks) {
            setupApplicationTest(hooks);

            test("sticky params when re-entering route", async function (assert) {
              await visit("/split-me");
              await fillIn('#name-input','QueryValue');
              assert.equal(currentURL(), '/split-me?name=QueryValue', "query param is updated in the url");
              await click('[data-test-index-link]');
              assert.equal(currentURL(), '/', "query param removed from url on navigation");
              await click('[data-test-split-me-link]');
              assert.equal(currentURL(), '/split-me?name=QueryValue', "query param is updated in the url");
              assert.ok(
                document.querySelector("[data-test-split-me-index]"),
                "split-me/index rendered",
              );
            });
          });

        `,
        'slow-test.js': `
          import { module, test } from "qunit";
          import { visit, waitFor, settled } from "@ember/test-helpers";
          import { setupApplicationTest } from "ember-qunit";

          module("Acceptance | slow", function (hooks) {
            setupApplicationTest(hooks);

            test("loading routes work", async function (assert) {
              visit("/slow");
              let element = await waitFor("[data-loading]");
              assert.dom(element).containsText("loading");
              globalThis.resolveSlowRoute({
                message: "I'm slow",
              });
              await settled();
              assert.dom("[data-slow]").containsText("I'm slow");
            });
          });
        `,
      },
    },
  });
}

tsAppScenarios
  .map('router-embroider', project => {
    setupScenario(project);

    if (isUsingQunit9(project)) {
      (project.files['tests'] as any)['test-helper.ts'] = `
  import Application from 'ts-app-template/app';
  import config from 'ts-app-template/config/environment';
  import * as QUnit from 'qunit';
  import { setApplication } from '@ember/test-helpers';
  import { setup } from 'qunit-dom';
  import { start as qunitStart, setupEmberOnerrorValidation } from 'ember-qunit';

  export function start() {

    setApplication(Application.create(config.APP));
    setup(QUnit.assert);
    setupEmberOnerrorValidation();
    qunitStart();
  }
  `;
    }
    project.mergeFiles({
      'ember-cli-build.js': `
        'use strict';

          const EmberApp = require('ember-cli/lib/broccoli/ember-app');
          const { compatBuild } = require('@embroider/compat');

          module.exports = async function (defaults) {
            const { buildOnce } = await import('@embroider/vite');
            const app = new EmberApp(defaults, {
                'ember-cli-babel': {
                  enableTypeScriptTransform: true,
                },
                '@embroider/macros': {
                  setOwnConfig: {
                    expectClassic: process.env.EMBROIDER_TEST_SETUP_FORCE === 'classic'
                  }
                }
              });

            return compatBuild(app, buildOnce, { splitAtRoutes: ['split-me'] });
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

      test(`type checks`, async function (assert) {
        let result = await app.execute('pnpm tsc');
        assert.equal(result.exitCode, 0, result.output);
      });

      test(`EMBROIDER pnpm test:ember`, async function (assert) {
        let result = await app.execute('pnpm test:ember', {
          env: {
            EMBROIDER_TEST_SETUP_FORCE: 'embroider',
            EMBROIDER_TEST_SETUP_OPTIONS: 'optimized',
          },
        });
        assert.equal(result.exitCode, 0, result.output);
      });
    });
  });

tsAppClassicScenarios
  .map('router-classic', project => {
    setupScenario(project);

    if (isUsingQunit9(project)) {
      (project.files['tests'] as any)['test-helper.ts'] = `
  import Application from 'ts-app-template/app';
  import config from 'ts-app-template/config/environment';
  import * as QUnit from 'qunit';
  import { setApplication } from '@ember/test-helpers';
  import { setup } from 'qunit-dom';
  import { start as qunitStart, setupEmberOnerrorValidation } from 'ember-qunit';
  import { loadTests } from 'ember-qunit/test-loader';

  setApplication(Application.create(config.APP));
  setup(QUnit.assert);
  setupEmberOnerrorValidation();
  loadTests()
  qunitStart();
  `;
    }

    project.mergeFiles({
      'ember-cli-build.js': `
      'use strict';

      const EmberApp = require('ember-cli/lib/broccoli/ember-app');
      const { maybeEmbroider } = require('@embroider/test-setup');

      module.exports = function (defaults) {
        let app = new EmberApp(defaults, {
          'ember-cli-babel': {
            enableTypeScriptTransform: true,
          },
          '@embroider/macros': {
            setOwnConfig: {
              expectClassic: process.env.EMBROIDER_TEST_SETUP_FORCE === 'classic'
            }
          }
        });

        return maybeEmbroider(app, {
          staticInvokables: true,
          splitAtRoutes: ['split-me'],
        });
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

      test(`CLASSIC pnpm test:ember`, async function (assert) {
        let result = await app.execute('pnpm ember test', {
          env: {
            EMBROIDER_TEST_SETUP_FORCE: 'classic',
          },
        });
        assert.equal(result.exitCode, 0, result.output);
      });
    });
  });
