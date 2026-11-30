/* eslint-disable ember/no-private-routing-service */
/*
  This code is adapted from ember-engines/addon/-private/router-ext.js.
*/
import EmberRouter from '@ember/routing/router';
import { buildWaiter } from '@ember/test-waiters';
import { isDestroying, isDestroyed } from '@ember/destroyable';
import { getOwner } from '@ember/owner';
import { run } from '@ember/runloop';
import type Resolver from 'ember-resolver';

interface GetRoute {
  (name: string): ReturnType<EmberRouter['_routerMicrolib']['getRoute']>;
  isEmbroiderRouterHandler?: true;
}

interface Transition {
  // Ember 7.5's route managers keep the route in bucket.route.
  routeInfos: { name: string; route?: unknown; bucket?: { route?: unknown } }[];
  resolveIndex: number;
  trigger(ignoreFailure: boolean, name: string, ...args: unknown[]): void;
}

interface Internals {
  _engineInfoByRoute: Record<string, { name: string }>;
  _routerMicrolib: {
    getRoute: GetRoute;
    activeTransition?: Transition;
  };
}

interface EmbroiderBundle {
  names: string[];
  load: () => Promise<{ default: Record<string, unknown> }>;
}

const waiter = buildWaiter('@embroider/router:lazy-route-waiter');

function embroiderBundles(): {
  _embroiderEngineBundles_?: EmbroiderBundle[];
  _embroiderRouteBundles_?: EmbroiderBundle[];
} {
  return globalThis as ReturnType<typeof embroiderBundles>;
}

// Not a class field: its default is set on the prototype after the class.
interface EmbroiderRouter {
  /**
    How long, in milliseconds, a lazy route or engine bundle can take to load
    before the router shows a loading state. Set it to `null` to turn that off.
  */
  bundleLoadingDelay: number | null;
}

class EmbroiderRouter extends EmberRouter {
  private seenByRoute = new Set<string>();
  private registeredBundles = new Map<EmbroiderBundle, { promise: Promise<void>; loaded: boolean }>();

  private lazyRoute(this: this & Internals, routeName: string): EmbroiderBundle | undefined {
    let bundles = embroiderBundles();
    if (bundles._embroiderRouteBundles_) {
      return bundles._embroiderRouteBundles_.find(bundle => bundle.names.indexOf(routeName) !== -1);
    }
    return undefined;
  }

  private lazyEngine(this: this & Internals, routeName: string): EmbroiderBundle | undefined {
    // Here we map engine names to route names. We need to do this because
    // engines can be specified with "as" such as:
    //
    // this.mount('lazy-engine', { path: '/use-lazy-engine', as: 'use-lazy-engine' });
    //
    // This presents a problem at build time since we cant get this "mount point" name. This is because the
    // router is dynamic and the string could be defined as anything. Luckly, this._engineInfoByRoute contains
    // mappings from routeName to the engines "original name" (which we know at build time).
    let bundles = embroiderBundles();
    let engine = this._engineInfoByRoute[routeName];
    if (engine && bundles._embroiderEngineBundles_) {
      let engineName = engine.name;
      return bundles._embroiderEngineBundles_.find(bundle => bundle.names.indexOf(engineName) !== -1);
    }
    return undefined;
  }

  private isEngine(this: this & Internals, name: string): boolean {
    return Boolean(this._engineInfoByRoute[name]);
  }

  // This is necessary in order to prevent the premature loading of lazy routes
  // when we are merely trying to render a link-to that points at them.
  // Unfortunately the stock query parameter behavior pulls on routes just to
  // check what their previous QP values were.
  _getQPMeta(this: this & Internals, handlerInfo: { name: string }, ...rest: unknown[]) {
    let bundle = this.lazyRoute(handlerInfo.name);
    if (bundle && !this.registeredBundles.get(bundle)?.loaded) {
      // unloaded split routes
      return undefined;
    }

    if (this.isEngine(handlerInfo.name) && !this.seenByRoute.has(handlerInfo.name)) {
      // unvisited engines, whether loaded or not, because the same bundle
      // could by mounted multiple places and engines expect to only run the
      // super._getQPMeta after they've been visited.
      return undefined;
    }

    bundle = this.lazyEngine(handlerInfo.name);
    if (bundle && !this.registeredBundles.get(bundle)?.loaded) {
      // unloaded lazy engines
      return undefined;
    }

    // @ts-expect-error extending private method
    return super._getQPMeta(handlerInfo, ...rest);
  }

  // This is the framework method that we're overriding to provide our own
  // handlerResolver.
  setupRouter(this: this & Internals, ...args: unknown[]) {
    // @ts-expect-error extending private method
    let isSetup = super.setupRouter(...args);
    let microLib = this._routerMicrolib;
    if (!microLib.getRoute.isEmbroiderRouterHandler) {
      microLib.getRoute = this._handlerResolver(microLib.getRoute.bind(microLib));
    }
    return isSetup;
  }

  private registerBundle(this: this & Internals, bundle: EmbroiderBundle) {
    let entry = this.registeredBundles.get(bundle);
    if (entry) {
      return entry.promise;
    } else {
      let resolve: (value: PromiseLike<void>) => void;
      entry = {
        promise: new Promise<void>(res => (resolve = res)),
        loaded: false,
      };
      this.registeredBundles.set(bundle, entry);

      /**
       * SAFETY: `registerBundle` can *only* be called if an owner exists (normally it's potentially undefined)
       */
      const owner = getOwner(this)!;
      // Stopped when the bundle arrives, so a fast load never shows a loading state.
      let stopLoadingState = this.showLoadingStateWhileSlow(bundle);
      resolve!(
        (async () => {
          let token = waiter.beginAsync();
          let modules: Record<string, unknown>;
          try {
            ({ default: modules } = await bundle.load());
          } catch (error) {
            // Forget the failed load, so the next transition into this bundle
            // tries again instead of getting the same rejection.
            this.registeredBundles.delete(bundle);
            throw error;
          } finally {
            stopLoadingState?.();
            waiter.endAsync(token);
          }
          /**
           * The app was torn down while we were loading,
           * so we don't need to proceed with what would otherwise be tossed work/effort.
           */
          if (isDestroyed(owner) || isDestroying(owner)) return;
          let resolver = owner.lookup('resolver:current') as Resolver | undefined;
          if (!resolver) {
            throw new Error(`This version of @embroider/router requires ember-resolver >= 13.1.0`);
          }
          resolver.addModules(modules);
          entry.loaded = true;
        })()
      );
      return entry.promise;
    }
  }

  // Checks after bundleLoadingDelay, and again until stopped, whether a
  // transition is waiting on the bundle, and shows a loading state for each one
  // that is. A transition can start waiting on a load that is already under
  // way: when a slow parent route resolves, or when the load was started by an
  // earlier transition or outside one. Plain timers, not the run loop's, so
  // settled() never waits on them.
  private showLoadingStateWhileSlow(this: this & Internals, bundle: EmbroiderBundle): (() => void) | undefined {
    const delay = this.bundleLoadingDelay;
    if (typeof delay !== 'number') return undefined;
    let shownFor: Transition | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let check = () => {
      if (isDestroying(this) || isDestroyed(this)) return;
      let transition = this.transitionWaitingOn(bundle);
      if (transition && transition !== shownFor) {
        shownFor = transition;
        this.enterLoadingState(transition);
      }
      // At least 50 ms apart, so a delay of 0 doesn't spin.
      timer = setTimeout(check, Math.max(delay, 50));
    };
    timer = setTimeout(check, delay);
    return () => clearTimeout(timer);
  }

  // The active transition, if it's waiting on this bundle right now. Not while
  // it's still resolving a route above the bundle's, where Ember handles
  // loading itself.
  private transitionWaitingOn(this: this & Internals, bundle: EmbroiderBundle): Transition | undefined {
    let transition = this._routerMicrolib.activeTransition;
    let waitingOn = transition?.routeInfos[transition.resolveIndex];
    if (waitingOn && (this.lazyRoute(waitingOn.name) ?? this.lazyEngine(waitingOn.name)) === bundle) {
      return transition;
    }
    return undefined;
  }

  // While a bundle loads, the route being entered doesn't exist yet, so Ember
  // can't enter its loading substate the way it does for a slow model hook.
  // Triggering Ember's loading event from the closest route that has loaded
  // enters the nearest loading route or substate above it instead.
  private enterLoadingState(transition: Transition) {
    // Ember passes the route that is loading. That one doesn't exist yet, so
    // pass the closest one that does.
    let loaded = transition.routeInfos[transition.resolveIndex - 1];
    let originRoute = loaded?.route ?? loaded?.bucket?.route;
    run(() => transition.trigger(true, 'loading', transition, originRoute));
  }

  private _handlerResolver(this: this & Internals, original: (name: string) => unknown) {
    let handler = ((name: string) => {
      const bundle = this.lazyRoute(name) ?? this.lazyEngine(name);
      this.seenByRoute.add(name);
      if (bundle) {
        if (this.registeredBundles.get(bundle)?.loaded) {
          return original(name);
        } else {
          return this.registerBundle(bundle).then(() => original(name));
        }
      } else {
        return original(name);
      }
    }) as GetRoute;
    handler.isEmbroiderRouterHandler = true;
    return handler;
  }
}

// On the prototype rather than in a class field, so that
// EmbroiderRouter.extend({ bundleLoadingDelay }) can override it. A class field
// is assigned in the constructor and would win over what .extend() puts on the
// prototype.
EmbroiderRouter.prototype.bundleLoadingDelay = 100;

export default EmbroiderRouter;
