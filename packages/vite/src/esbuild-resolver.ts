import type { Plugin as EsBuildPlugin, OnLoadResult, PluginBuild, ResolveResult } from 'esbuild';
import core, { ModuleRequest, type VirtualResponse } from '@embroider/core';
const { ResolverLoader, virtualContent } = core;
import fs from 'fs-extra';
const { readFileSync } = fs;
import { EsBuildRequestAdapter } from './esbuild-request.js';
import { assertNever } from 'assert-never';
import { hbsToJS } from '@embroider/core';
import { Preprocessor } from 'content-tag';
import { extname } from 'path';
import { BackChannel } from './backchannel.js';
import type { transformAsync as TransformAsyncValue } from '@babel/core';

type TransformAsyncFn = typeof TransformAsyncValue;

export function esBuildResolver(): EsBuildPlugin {
  let resolverLoader = new ResolverLoader(process.cwd());
  let preprocessor = new Preprocessor();

  let babelCorePromise;
  let babelCoreTransformAsync: undefined | TransformAsyncFn;
  async function loadBabel() {
    try {
      const babelCore = await import('@babel/core');

      babelCoreTransformAsync = babelCore.transformAsync;
    } catch (e) {
      if (e.code === 'ERR_MODULE_NOT_FOUND') {
        throw new Error(`Could not load the peerDependency: "@babel/core". Please add "@babel/core" to your project.`);
      }

      throw e;
    }
  }

  async function transformAsync(...args: Parameters<TransformAsyncFn>): ReturnType<TransformAsyncFn> {
    if (!babelCoreTransformAsync) {
      throw new Error(`peerDependency "@babel/core" was not loaded. Please add "@babel/core" to your project.`);
    }

    return babelCoreTransformAsync(...args);
  }

  async function transformAndAssert(src: string, filename: string): Promise<string> {
    await (babelCorePromise ||= loadBabel());

    const result = await transformAsync(src, { filename });

    if (!result || result.code == null) {
      throw new Error(`Failed to load file ${filename} in esbuild-hbs-loader`);
    }
    return result.code!;
  }

  async function onLoad({
    path,
    namespace,
    pluginData,
  }: {
    path: string;
    namespace: string;
    pluginData?: { virtual: VirtualResponse };
  }): Promise<OnLoadResult> {
    let src: string;
    if (namespace === 'embroider-virtual') {
      // castin because response in our namespace are supposed to always have
      // this pluginData.
      src = virtualContent(pluginData!.virtual, resolverLoader.resolver).src;
    } else {
      src = readFileSync(path, 'utf8');
    }
    if (path.endsWith('.hbs')) {
      src = hbsToJS(src);
    } else if (['.gjs', '.gts'].some(ext => path.endsWith(ext))) {
      let { code /*,  map */ } = preprocessor.process(src, { filename: path, inline_source_map: true });
      src = code;
    }
    if (['.hbs', '.gjs', '.gts', '.js', '.ts'].some(ext => path.endsWith(ext))) {
      src = await transformAndAssert(src, path);
    }
    return { contents: src };
  }

  return {
    name: 'embroider-esbuild-resolver',
    setup(build) {
      const phase = detectPhase(build);

      let backChannel: BackChannel | undefined;
      if (phase === 'scanning') {
        // this is created here because of the lifetime it should have. When we
        // catch vite lying to esbuild about missing deps actually being
        // "external", we need to remember that fact for the remainder of the
        // depscan, because if esbuild asks again it will hit a cache and we
        // won't get to observe it again.
        backChannel = new BackChannel();
      }

      // Embroider Resolver
      build.onResolve({ filter: /./ }, async ({ path, importer, pluginData, kind }) => {
        if (phase === 'bundling' && path.startsWith('virtual:')) {
          // The dep optimizer resolves without the user's vite plugins, so it
          // cannot load their virtual modules. Vite resolves the import with
          // those plugins when it serves the optimized file.
          return { path, external: true };
        }
        let request = ModuleRequest.create(EsBuildRequestAdapter.create, {
          packageCache: resolverLoader.resolver.packageCache,
          phase,
          build,
          kind,
          path,
          importer,
          pluginData,
          backChannel,
        });
        if (!request) {
          return null;
        }
        let resolution = await resolverLoader.resolver.resolve(request);
        switch (resolution.type) {
          case 'found':
            return resolution.result;
          case 'not_found':
            return resolution.err;
          default:
            throw assertNever(resolution);
        }
      });

      if (phase === 'bundling') {
        // during bundling phase, we need to provide our own extension
        // searching. We do it here in its own resolve plugin so that it's
        // sitting beneath the embroider resolver since it expects the ambient
        // system to have extension search.
        build.onResolve({ filter: /./ }, async ({ path, importer, namespace, resolveDir, pluginData, kind }) => {
          if (pluginData?.embroiderExtensionResolving) {
            // reentrance
            return null;
          }

          let firstResult: ResolveResult | undefined;

          for (let requestName of extensionSearch(path, resolverLoader.resolver.options.resolvableExtensions)) {
            let result = await build.resolve(requestName, {
              namespace,
              resolveDir,
              importer,
              kind,
              // avoid reentrance
              pluginData: { ...pluginData, embroiderExtensionResolving: true },
            });

            if (result.errors.length > 0) {
              // if extension search fails, we want to let the first failure be the
              // one that propagates, so that the error message makes sense.
              firstResult = result;
            } else {
              return result;
            }
          }

          return firstResult;
        });
      }

      // we need to handle everything from our special namespaces
      build.onLoad({ namespace: 'embroider-virtual', filter: /./ }, onLoad);
      build.onLoad({ namespace: 'embroider-template-tag', filter: /./ }, onLoad);

      // we need to handle all hbs
      build.onLoad({ filter: /\.hbs$/ }, onLoad);

      // we need to handle all GJS (to preprocess) and JS (to run macros)
      build.onLoad({ filter: /\.g?[jt]s$/ }, onLoad);
    },
  };
}

function detectPhase(build: PluginBuild): 'bundling' | 'scanning' | 'other' {
  let plugins = (build.initialOptions.plugins ?? []).map(p => p.name);
  if (plugins.includes('vite:dep-pre-bundle')) {
    return 'bundling';
  } else if (plugins.includes('vite:dep-scan')) {
    return 'scanning';
  } else {
    return 'other';
  }
}

function* extensionSearch(specifier: string, extensions: string[]): Generator<string> {
  yield specifier;
  // when there's no explicit extension, we may do extension search
  if (extname(specifier) === '') {
    for (let ext of extensions) {
      yield specifier + ext;
    }
  }
}
