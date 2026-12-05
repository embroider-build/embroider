import { minimalAppScenarios } from './scenarios';
import type { PreparedApp } from 'scenario-tester';
import QUnit from 'qunit';

const { module: Qmodule, test } = QUnit;

// Ember's own strict resolver, which `Application#modules` uses, ships in 7.3.
minimalAppScenarios
  .skip('lts_5_12')
  .skip('lts_6_12')
  .map('router-engine-loader', project => {
    project.mergeFiles({
      src: {
        'app.js': `
          import Application from '@ember/application';
          import Router from './router.js';
          import lazyEngineRoutes from './lazy-engine/routes.js';

          export default class App extends Application {
            modules = {
              './router': Router,
              ...import.meta.glob('./templates/**/*.gjs', { eager: true }),
              './route-maps/lazy-engine': lazyEngineRoutes,
              './engines/lazy-engine': () => import('./lazy-engine/engine.js'),
              // The resolver looks \`other_engine\` up as \`other-engine\`.
              './route-maps/other-engine': lazyEngineRoutes,
              './engines/other-engine': () => import('./lazy-engine/engine.js'),
            };
          }
        `,
        'router.js': `
          import EmbroiderRouter from '@embroider/router';
          import config from '#config';

          export default class Router extends EmbroiderRouter {
            location = config.locationType;
            rootURL = config.rootURL;
          }

          Router.map(function () {
            this.mount('lazy-engine', { path: '/lazy' });
            this.mount('lazy-engine', { as: 'lazy-two', path: '/lazy-two' });
            this.mount('other_engine', { path: '/other' });
          });
        `,
        templates: {
          'application.gjs': `
            import { LinkTo } from '@ember/routing';

            <template>
              <LinkTo @route="lazy-engine" data-test-lazy-link>Lazy engine</LinkTo>
              {{outlet}}
            </template>
          `,
        },
        'lazy-engine': {
          'engine.js': `
            import Engine from '@ember/engine';
            import ApplicationTemplate from './templates/application.gjs';

            export default class LazyEngine extends Engine {
              modules = {
                './templates/application': ApplicationTemplate,
              };
            }
          `,
          'routes.js': `export default function () {}`,
          templates: {
            'application.gjs': `<template><p data-test-lazy-engine>Lazy engine</p></template>`,
          },
        },
      },
      tests: {
        // The release and canary scenarios swap in a classic app's test helper.
        'test-helper.js': `
          import Application from '#src/app';
          import config, { enterTestMode } from '#config';
          import * as QUnit from 'qunit';
          import { setApplication } from '@ember/test-helpers';
          import { setup } from 'qunit-dom';
          import { start as qunitStart, setupEmberOnerrorValidation } from 'ember-qunit';

          export function start() {
            enterTestMode();
            setApplication(Application.create(config.APP));
            setup(QUnit.assert);
            setupEmberOnerrorValidation();
            qunitStart();
          }
        `,
        acceptance: {
          'lazy-engine-loader-test.js': `
            import { module, test } from 'qunit';
            import {
              currentURL,
              resetOnerror,
              settled,
              setupOnerror,
              visit,
              waitUntil,
            } from '@ember/test-helpers';
            import { setupApplicationTest } from 'ember-qunit';

            module('Acceptance | lazy engine loader', function (hooks) {
              setupApplicationTest(hooks);

              let loads;
              let hold;
              let failNext;

              // A visit replaces the loader with the engine in the resolver,
              // which outlives each test, so each test registers it again.
              hooks.beforeEach(function () {
                loads = 0;
                hold = undefined;
                failNext = false;
                this.owner.lookup('resolver:current').addModules({
                  './engines/lazy-engine': async () => {
                    loads++;
                    await hold;
                    if (failNext) {
                      failNext = false;
                      throw new Error('engine failed to load');
                    }
                    return import('#src/lazy-engine/engine.js');
                  },
                });
              });

              test('the router calls it on the first visit to either mount', async function (assert) {
                await visit('/');
                assert.dom('[data-test-lazy-link]').hasAttribute('href', '/lazy');
                assert.strictEqual(loads, 0, 'not called at boot or for a link');

                await visit('/lazy');
                assert.dom('[data-test-lazy-engine]').exists();
                assert.strictEqual(loads, 1);

                await visit('/lazy-two');
                assert.dom('[data-test-lazy-engine]').exists();
                assert.strictEqual(loads, 1, 'the second mount reuses the loaded engine');
              });

              test('transitions that start while it loads share one load', async function (assert) {
                let release;
                hold = new Promise((resolve) => (release = resolve));
                await visit('/');
                let router = this.owner.lookup('service:router');

                router.transitionTo('lazy-engine');
                await waitUntil(() => loads === 1);
                router.transitionTo('lazy-two');
                // Let the second transition ask for the engine before it loads.
                await new Promise((resolve) => setTimeout(resolve));
                release();
                await settled();

                assert.strictEqual(loads, 1);
                assert.strictEqual(currentURL(), '/lazy-two');
              });

              test('a failed load is retried on the next visit', async function (assert) {
                failNext = true;
                // Ember reports the failure through onerror as well as the visit.
                setupOnerror((error) => {
                  if (error.message !== 'engine failed to load') throw error;
                });

                try {
                  await assert.rejects(visit('/lazy'), /engine failed to load/);
                  await visit('/lazy');
                  assert.dom('[data-test-lazy-engine]').exists();
                  assert.strictEqual(loads, 2);
                } finally {
                  resetOnerror();
                }
              });

              test('an engine whose name the resolver normalizes loads', async function (assert) {
                await visit('/other');
                assert.dom('[data-test-lazy-engine]').exists();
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

      test(`pnpm test`, async function (assert) {
        let result = await app.execute('pnpm test');
        assert.equal(result.exitCode, 0, result.output);
      });
    });
  });
