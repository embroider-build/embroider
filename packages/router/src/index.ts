/* eslint-disable ember/no-private-routing-service */
/*
  This code is adapted from ember-engines/addon/-private/router-ext.js.
*/
import EmberRouter from '@ember/routing/router';
import { buildWaiter } from '@ember/test-waiters';
import { isDestroying, isDestroyed } from '@ember/destroyable';
import { getOwner } from '@ember/owner';
import { _backburner, schedule, scheduleOnce } from '@ember/runloop';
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

class EmbroiderRouter extends EmberRouter {
  private seenByRoute = new Set<string>();
  private registeredBundles = new Map<EmbroiderBundle, { promise: Promise<void>; loaded: boolean }>();
  // Where each transition has had a loading event, Ember's own included, as
  // the length of the route infos the event went to.
  private loadingEventsAt = new WeakMap<object, Set<number>>();
  private pendingBundles = 0;
  private listeningToRunLoops = false;
  private checkInThisRunLoop = () =>
    scheduleOnce('routerTransitions', this as this & Internals, this.scheduleLoadingEvent);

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
      let triggerEvent = microLib.triggerEvent;
      microLib.triggerEvent = (routeInfos, ignoreFailure, name, args) => {
        let [transition] = args;
        if (name === 'loading' && typeof transition === 'object' && transition) {
          let at = this.loadingEventsAt.get(transition) ?? new Set();
          this.loadingEventsAt.set(transition, at.add(routeInfos.length));
        }
        return triggerEvent.call(microLib, routeInfos, ignoreFailure, name, args);
      };
    }
    return isSetup;
  }

  private registerBundle(bundle: EmbroiderBundle) {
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
      this.pendingBundles++;
      this.listenToRunLoops(true);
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
            if (--this.pendingBundles === 0) {
              this.listenToRunLoops(false);
            }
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

  // While a bundle downloads, checks in every run loop whether a transition has
  // started waiting on it, the way Ember checks each route as it starts to
  // resolve. A transition can get there in a later run loop than the one that
  // started the download, after a slow parent route.
  private listenToRunLoops(listen: boolean) {
    if (listen === this.listeningToRunLoops) return;
    this.listeningToRunLoops = listen;
    if (listen) {
      _backburner.on('begin', this.checkInThisRunLoop);
    } else {
      _backburner.off('begin', this.checkInThisRunLoop);
    }
  }

  willDestroy() {
    this.listenToRunLoops(false);
    super.willDestroy();
  }

  // A lazy route doesn't exist until its bundle arrives, so Ember can't schedule
  // a loading event for it the way it does for a route with a slow model hook.
  // This schedules one in the same queue, behind any Ember has already queued,
  // so that a transition Ember already gave one at this point doesn't get a
  // second.
  private scheduleLoadingEvent(this: this & Internals) {
    schedule('routerTransitions', this, this.enterLoadingStateIfWaiting);
  }

  // Triggering the event from the closest route that has loaded enters the
  // nearest loading route or substate above the one being waited on.
  private enterLoadingStateIfWaiting(this: this & Internals) {
    if (isDestroying(this) || isDestroyed(this)) return;
    let transition = this._routerMicrolib.activeTransition;
    if (!transition || this.loadingEventsAt.get(transition)?.has(transition.resolveIndex + 1)) return;
    let waitingOn = transition.routeInfos[transition.resolveIndex];
    let bundle = waitingOn && (this.lazyRoute(waitingOn.name) ?? this.lazyEngine(waitingOn.name));
    if (!bundle || this.registeredBundles.get(bundle)?.loaded) return;
    let loaded = transition.routeInfos[transition.resolveIndex - 1];
    let originRoute = loaded?.route ?? loaded?.bucket?.route;
    transition.trigger(true, 'loading', transition, originRoute);
  }

  private _handlerResolver(this: this & Internals, original: (name: string) => unknown) {
    let handler = ((name: string) => {
      const bundle = this.lazyRoute(name) ?? this.lazyEngine(name);
      this.seenByRoute.add(name);
      if (bundle) {
        if (this.registeredBundles.get(bundle)?.loaded) {
          return original(name);
        } else {
          this.checkInThisRunLoop();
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

export default EmbroiderRouter;
