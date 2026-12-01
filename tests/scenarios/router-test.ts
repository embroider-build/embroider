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

        return compatBuild(app, buildOnce, { splitAtRoutes: ['split-me', 'parent.lazy-child', 'parent.lazy-redirect'] });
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
        'parent.ts': `
          import Route from "@ember/routing/route";
          export default class ParentRoute extends Route {
            model() {
              // A test can make the parent slow by setting this to a promise.
              return (globalThis as any).parentModel;
            }
          }
        `,
        parent: {
          'lazy-redirect.ts': `
            import Route from "@ember/routing/route";
            import { getOwner } from "@ember/owner";
            export default class LazyRedirectRoute extends Route {
              beforeModel() {
                (getOwner(this) as any).lookup("service:router").transitionTo("index");
              }
            }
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
        'parent.hbs': `<div data-parent>{{outlet}}</div>`,
        'parent-loading.hbs': `<div data-parent-loading>loading parent</div>`,
        parent: {
          'loading.hbs': `<div data-parent-child-loading>loading a child of parent</div>`,
          'lazy-child.hbs': `<div data-lazy-child>lazy child</div>`,
        },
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
            this.route('parent', function () {
              this.route('lazy-child');
              this.route('lazy-redirect');
            });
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
            settled,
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
                let applicationModel: Promise<unknown> | undefined;
                class ApplicationRoute extends Route {
                  model() {
                    return applicationModel;
                  }

                  @action loading(_transition: unknown, originRoute?: Route) {
                    loadingOrigins.push(originRoute?.routeName);
                    return true;
                  }
                }

                // Only here: an app-wide loading template also shows while the
                // app boots, which changes what the failed-load test above sees.
                hooks.beforeEach(function () {
                  loadingOrigins = [];
                  applicationModel = undefined;
                  this.owner.register("route:application", ApplicationRoute);
                  this.owner.register(
                    "template:loading",
                    hbs\`<div data-test-app-loading>loading the route</div>\`,
                  );
                });

                let routeBundle = (name: string) =>
                  ((globalThis as any)._embroiderRouteBundles_ as {
                    names: string[];
                    load: () => Promise<unknown>;
                  }[]).find((b) => b.names.includes(name))!;
                let splitMeBundle = () => routeBundle("split-me");

                // Holds the named route's bundle's next load until release() is called.
                let holdBundle = (name: string) => {
                  let bundle = routeBundle(name);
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
                let holdSplitMe = () => holdBundle("split-me");

                test("a bundle that is still downloading shows the nearest loading template", async function (assert) {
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

                test("a bundle that has already loaded doesn't enter a loading state", async function (assert) {
                  await visit("/split-me");
                  await visit("/");
                  loadingOrigins = [];

                  let seen = false;
                  let observer = new MutationObserver(() => {
                    seen ||= Boolean(document.querySelector("[data-test-app-loading]"));
                  });
                  observer.observe(document.body, { childList: true, subtree: true });
                  await visit("/split-me");
                  observer.disconnect();

                  assert.false(seen, "no loading template");
                  assert.deepEqual(loadingOrigins, [], "no loading actions");
                  assert.ok(document.querySelector("[data-test-split-me-index]"), "split-me/index rendered");
                });

                test("a bundle that fails while the loading template shows can be retried", async function (assert) {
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

                test("a transition that replaces the one waiting on the bundle only gets its own loading state", async function (this: { owner: any }, assert) {
                  await visit("/");
                  let held = holdSplitMe();
                  try {
                    (this.owner.lookup("service:router") as any).transitionTo("split-me").catch(() => {});
                    await waitFor("[data-test-app-loading]");
                    let visiting = visit("/slow");
                    await waitFor("[data-loading]");

                    // visit() waits for the bundle's test waiter too.
                    held.release();
                    (globalThis as any).resolveSlowRoute({ message: "done" });
                    await visiting;
                    assert.deepEqual(
                      loadingOrigins,
                      ["application", "slow"],
                      "one loading event for the bundle, then Ember's own for the slow route",
                    );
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

                    let visiting = visit("/split-me");
                    await waitFor("[data-test-app-loading]");
                    assert.deepEqual(loadingOrigins, ["application"], "the loading actions ran");

                    held.release();
                    await visiting;
                    assert.ok(document.querySelector("[data-test-split-me-index]"), "split-me/index rendered");
                  } finally {
                    held.restore();
                  }
                });

                test("a lazy route behind a slow application model gets a loading event once the model resolves", async function (assert) {
                  let resolveModel!: () => void;
                  applicationModel = new Promise<void>((resolve) => (resolveModel = resolve));
                  let held = holdSplitMe();
                  try {
                    let visiting = visit("/split-me");
                    await waitUntil(() => loadingOrigins.length === 1);
                    assert.notOk(
                      document.querySelector("[data-test-app-loading]"),
                      "Ember's event for the application model can't use the application's own loading template",
                    );

                    resolveModel();
                    await waitFor("[data-test-app-loading]");
                    assert.deepEqual(
                      loadingOrigins,
                      ["application", "application"],
                      "Ember's for the model, then the router's for the bundle",
                    );

                    held.release();
                    await visiting;
                    assert.ok(document.querySelector("[data-test-split-me-index]"), "split-me/index rendered");
                  } finally {
                    resolveModel();
                    held.restore();
                  }
                });

                for (let [from, when] of [
                  ["/parent", "has already loaded"],
                  ["/", "loads in the same transition"],
                ] as const) {
                  test(\`a lazy child shows its parent's child loading substate when the parent \${when}\`, async function (assert) {
                    await visit(from);
                    loadingOrigins = [];
                    let held = holdBundle("parent.lazy-child");
                    // Any loading template of a route that has finished, at any point.
                    let seen = new Set<string>();
                    let observer = new MutationObserver(() => {
                      for (let selector of ["[data-parent-loading]", "[data-test-app-loading]"]) {
                        if (document.querySelector(selector)) seen.add(selector);
                      }
                    });
                    observer.observe(document.body, { childList: true, subtree: true });
                    try {
                      let visiting = visit("/parent/lazy-child");
                      await waitFor("[data-parent-child-loading]");
                      assert.ok(document.querySelector("[data-parent]"), "the parent stays rendered");
                      assert.deepEqual(loadingOrigins, ["parent"], "one loading event, from the parent");

                      held.release();
                      await visiting;
                      assert.deepEqual(
                        [...seen],
                        [],
                        "neither the parent nor the application entered its own loading state",
                      );
                      assert.ok(document.querySelector("[data-lazy-child]"), "the lazy child rendered");
                      assert.notOk(
                        document.querySelector("[data-parent-child-loading]"),
                        "and the loading substate is gone",
                      );
                    } finally {
                      observer.disconnect();
                      held.restore();
                    }
                  });
                }

                test("a parent with a slow model leaves its own loading substate once it finishes", async function (assert) {
                  await visit("/");
                  loadingOrigins = [];
                  let resolveParent!: () => void;
                  (globalThis as any).parentModel = new Promise<void>((resolve) => (resolveParent = resolve));
                  let held = holdBundle("parent.lazy-child");
                  try {
                    let visiting = visit("/parent/lazy-child");
                    await waitFor("[data-parent-loading]");
                    assert.ok(true, "Ember's loading substate for the parent's own model");

                    resolveParent();
                    await waitFor("[data-parent-child-loading]");
                    assert.notOk(document.querySelector("[data-parent-loading]"), "the finished parent left it");
                    assert.ok(document.querySelector("[data-parent]"), "and rendered");
                    assert.deepEqual(
                      loadingOrigins,
                      ["parent", "parent"],
                      "Ember's event for the parent's model, then the router's for the child's bundle",
                    );

                    held.release();
                    await visiting;
                    assert.ok(document.querySelector("[data-lazy-child]"), "the lazy child rendered");
                  } finally {
                    resolveParent();
                    (globalThis as any).parentModel = undefined;
                    held.restore();
                  }
                });

                test("an aborted transition leaves the app where Ember leaves it for a slow model", async function (this: { owner: any }, assert) {
                  let router = this.owner.lookup("service:router") as any;
                  let abortWhileLoading = async (
                    routeName: string,
                    loadingSelector: string,
                    finish: () => void,
                  ) => {
                    await visit("/");
                    let transition = router.transitionTo(routeName);
                    transition.catch(() => {});
                    await waitFor(loadingSelector);
                    transition.abort();
                    finish();
                    await settled();
                    return {
                      url: currentURL(),
                      loadingShows: Boolean(document.querySelector(loadingSelector)),
                    };
                  };

                  let slow = await abortWhileLoading("slow", "[data-loading]", () =>
                    (globalThis as any).resolveSlowRoute({ message: "done" }),
                  );
                  loadingOrigins = [];
                  let held = holdSplitMe();
                  try {
                    let lazy = await abortWhileLoading("split-me", "[data-test-app-loading]", () =>
                      held.release(),
                    );
                    assert.deepEqual(lazy, slow, "the same URL and loading state as after a slow model");
                    assert.deepEqual(loadingOrigins, ["application"], "no loading event after the abort");

                    await visit("/split-me");
                    assert.ok(document.querySelector("[data-test-split-me-index]"), "the route can still be entered");
                  } finally {
                    held.restore();
                  }
                });

                test("a lazy route that redirects once its bundle arrives ends up where it redirects", async function (assert) {
                  await visit("/parent");
                  loadingOrigins = [];
                  let held = holdBundle("parent.lazy-redirect");
                  try {
                    let visiting = visit("/parent/lazy-redirect");
                    await waitFor("[data-parent-child-loading]");

                    held.release();
                    await visiting;
                    assert.strictEqual(currentURL(), "/", "redirected");
                    assert.notOk(document.querySelector("[data-parent-child-loading]"), "no loading template left");
                    assert.deepEqual(loadingOrigins, ["parent"], "one loading event, for the bundle");
                  } finally {
                    held.restore();
                  }
                });

                test("a query-param-only transition doesn't enter a loading state while another bundle downloads", async function (this: { owner: any }, assert) {
                  await visit("/split-me");
                  loadingOrigins = [];
                  let held = holdBundle("parent.lazy-child");
                  let seen = false;
                  let observer = new MutationObserver(() => {
                    seen ||= Boolean(document.querySelector("[data-test-app-loading], [data-parent-child-loading]"));
                  });
                  try {
                    // Starts the other download outside a transition, as a LinkTo's active check can.
                    (this.owner.lookup("router:main") as any)._routerMicrolib.getRoute("parent.lazy-child");
                    observer.observe(document.body, { childList: true, subtree: true });

                    let changing = fillIn("#name-input", "ed");
                    await waitUntil(() => currentURL() === "/split-me?name=ed");
                    held.release();
                    await changing;

                    assert.false(seen, "no loading template");
                    assert.deepEqual(loadingOrigins, [], "no loading actions");
                  } finally {
                    observer.disconnect();
                    held.restore();
                  }
                });

                test("two bundles downloading at once only give the waiting transition a loading state", async function (this: { owner: any }, assert) {
                  await visit("/");
                  loadingOrigins = [];
                  let heldSplitMe = holdSplitMe();
                  let heldChild = holdBundle("parent.lazy-child");
                  try {
                    (this.owner.lookup("router:main") as any)._routerMicrolib.getRoute("split-me");
                    let visiting = visit("/parent/lazy-child");
                    await waitFor("[data-parent-child-loading]");

                    heldSplitMe.release();
                    await new Promise((resolve) => setTimeout(resolve, 50));
                    assert.ok(document.querySelector("[data-parent-child-loading]"), "still waiting on its own bundle");
                    assert.deepEqual(loadingOrigins, ["parent"], "no event for the other bundle");

                    heldChild.release();
                    await visiting;
                    assert.ok(document.querySelector("[data-lazy-child]"), "the lazy child rendered");

                    await visit("/split-me");
                    assert.deepEqual(loadingOrigins, ["parent"], "the other bundle had already loaded");
                  } finally {
                    heldSplitMe.restore();
                    heldChild.restore();
                  }
                });

                test("a bundle that fails shows the error template instead of the loading one", async function (this: { owner: any }, assert) {
                  this.owner.register(
                    "template:error",
                    hbs\`<div data-test-app-error>{{@model.message}}</div>\`,
                  );
                  await visit("/");
                  let bundle = splitMeBundle();
                  let load = bundle.load;
                  bundle.load = () => {
                    bundle.load = load;
                    return new Promise((_, reject) =>
                      setTimeout(() => reject(new Error("bundle failed to load")), 100),
                    );
                  };
                  setupOnerror((error) => {
                    if ((error as Error).message !== "bundle failed to load") throw error;
                  });

                  try {
                    let visiting = visit("/split-me").catch(() => {});
                    await waitFor("[data-test-app-loading]");
                    await waitFor("[data-test-app-error]");
                    assert.notOk(document.querySelector("[data-test-app-loading]"), "the loading template is gone");
                    assert.ok(
                      document.querySelector("[data-test-app-error]")!.textContent!.includes("bundle failed to load"),
                      "the error template shows the error",
                    );
                    await visiting;
                  } finally {
                    bundle.load = load;
                    resetOnerror();
                  }
                });

                test("booting straight into a lazy route has one loading event", async function (assert) {
                  let held = holdSplitMe();
                  try {
                    let visiting = visit("/split-me");
                    await waitFor("[data-test-app-loading]");

                    held.release();
                    await visiting;
                    assert.deepEqual(loadingOrigins, ["application"], "one event, not one each from Ember and the router");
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

            return compatBuild(app, buildOnce, { splitAtRoutes: ['split-me', 'parent.lazy-child', 'parent.lazy-redirect'] });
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
          splitAtRoutes: ['split-me', 'parent.lazy-child', 'parent.lazy-redirect'],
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
