# @embroider/router

A tiny extension to the stock Ember Router that detects the presence
of lazy route bundles and loads them when needed.

## Compatibility

- Ember.js v3.28 or above
- Ember CLI v3.28 or above
- Node.js v16 or above

This router only works in an app that Embroider builds
with route splitting or lazy engines,
or one that registers lazy engines as loaders (see below).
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

## Lazy engines in `modules`

An app on a strict resolver (`Application#modules`, from Ember 7.3) can register a lazy engine as a loader instead of a bundle:

```js
export default class App extends Application {
  modules = {
    './router': Router,
    './route-maps/blog': blogRoutes,
    './engines/blog': () => import('blog/engine'),
  };
}
```

The router calls the loader the first time one of the engine's routes is entered, and registers the module it returns in its place. The route map stays eager, because the router needs it to build its routes. Write the loader as an arrow or async function: a `function` has a prototype, so the router would take it for the Engine class.

Loaders for nested engines go in the app's `modules` too, because Ember builds every routable engine from the app. This needs a strict resolver: `ember-resolver` keys engines as `<name>/engine`, so the router can't replace a loader registered there.

## Notes on usage with pods

If you use the pod file layout for your routes, you have to make sure to set a non-undefined `podModulePrefix` in your `config/environment.js`. `podModulePrefix: ''` is also allowed. Otherwise, your pod routes will not be picked up by Embroider.

## License

This project is licensed under the [MIT License](LICENSE.md).
