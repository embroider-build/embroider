# @embroider/router

A tiny extension to the stock Ember Router that detects the presence
of lazy route bundles and loads them when needed.

## Compatibility

- Ember.js v3.28 or above
- Ember CLI v3.28 or above
- Node.js v16 or above

This router only works in an app that Embroider builds
with route splitting or lazy engines.
If you do not use route splitting,
import the stock router from `@ember/routing/router`.

## Limitations

### Route "serialize" hook Not Supported

When using lazily-loaded routes, the `serialize` hook on `Route` is not supported, because this would require us to load a `Route` when someone is only linking to it, not actually visiting it.

### Route Unit Tests may need to be updated

Once you enable lazy loading of routes, any Route unit tests that try to `lookup('route:your-route-name')` can fail because the route is not necessarily loaded. You can adjust your tests to explicitly import and register the Route:

```diff
import { module, test } from 'qunit';
import { setupTest } from 'ember-qunit';
+ import ExampleRoute from 'your-app/routes/example';

module('Unit | Route | example', function (hooks) {
  setupTest(hooks);

+ hooks.beforeEach(function () {
+   this.owner.register('route:example', ExampleRoute);
+ });

  test('it exists', function (assert) {
    let route = this.owner.lookup('route:example');
    assert.ok(route);
  });
});
```

## Installation

```
ember install @embroider/router
```

In your `router.js` file, import our router instead of the stock one:

```diff
-import EmberRouter from '@ember/routing/router';
+import EmberRouter from '@embroider/router';
```

In your `ember-cli-build.js` file, list the routes to split out of the app:

```js
return compatBuild(app, buildOnce, { splitAtRoutes: ['my-route'] });
```

## Loading states

A lazy route or engine can only be entered once its bundle has downloaded. If that takes more than 100 ms, the router fires Ember's `loading` event from the closest route that has already loaded. A bundle that arrives sooner shows nothing, so fast loads don't flash.

Ember then handles the event as it would for a slow model hook, but only routes that have loaded take part. For a top-level lazy route that's `app/templates/loading` (or `application-loading`). The lazy route's own `<route>-loading` template isn't used, and neither is any loading template inside the bundle. `loading` actions run too, with the closest loaded route as `originRoute`.

To change the delay, set `bundleLoadingDelay` in milliseconds, or set it to `null` to turn this off:

```js
export default class Router extends EmberRouter {
  location = config.locationType;
  rootURL = config.rootURL;
  bundleLoadingDelay = 250;
}
```

## Notes on usage with pods

If you use the pod file layout for your routes, you have to make sure to set a non-undefined `podModulePrefix` in your `config/environment.js`. `podModulePrefix: ''` is also allowed. Otherwise, your pod routes will not be picked up by Embroider.

## License

This project is licensed under the [MIT License](LICENSE.md).
