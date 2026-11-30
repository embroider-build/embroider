import { describe, expect, it, vi } from 'vitest';
import { rolldown } from 'rolldown';
import { babel } from '@rollup/plugin-babel';
import { join } from 'path';
import { ember, extensions } from '../src/ember';

// `ember()` creates a resolver, which needs an Embroider app. These tests don't use it.
vi.mock('@embroider/core', async importOriginal => {
  const actual = await importOriginal();
  class ResolverLoader {}
  return { ...actual, default: { ...actual, ResolverLoader }, ResolverLoader };
});

// The plugins `ember()` shares with optimizeDeps when the app configures Babel
// the way the app and addon blueprints do, with `extensions`.
async function optimizeDepsPlugins(babelPlugins = []) {
  const config = {
    plugins: [babel({ babelHelpers: 'bundled', babelrc: false, configFile: false, extensions, plugins: babelPlugins })],
  };
  const { config: hook } = ember().find(plugin => plugin.name === 'vite-plugin-ember-config');
  await hook.call({ meta: { rolldownVersion: '1.0.0' } }, config, { command: 'serve', mode: 'development' });
  return config.optimizeDeps.rolldownOptions.plugins;
}

async function prebundle(plugins, fixture = 'json-dependency') {
  const build = await rolldown({
    input: join(__dirname, 'fixtures', fixture, 'index.js'),
    plugins,
    logLevel: 'silent',
  });
  const { output } = await build.generate({ format: 'esm' });
  // CI installs the latest rolldown, whose runtime helper and comments change
  // between releases, so keep only the code rendered for the fixture's modules.
  return Object.entries(output[0].modules)
    .filter(([id]) => !id.includes('\0'))
    .map(([, { code }]) => code.replace(/^\/\/.*\n?/gm, '').trim())
    .join('\n');
}

function markRun() {
  return {
    visitor: {
      StringLiteral(path) {
        if (path.node.value === 'not run') path.node.value = 'run';
      },
    },
  };
}

describe('plugins shared with optimizeDeps', () => {
  it('prebundle a dependency that requires JSON', async () => {
    const code = await prebundle(await optimizeDepsPlugins());

    expect(code).toMatchInlineSnapshot(`
      "var require_list = /* @__PURE__ */ __commonJSMin(((exports, module) => {
      	module.exports = ["list-item"];
      }));
      var require_map = /* @__PURE__ */ __commonJSMin(((exports, module) => {
      	module.exports = { "key": "map-value" };
      }));
      var require_json_dependency = /* @__PURE__ */ __commonJSMin(((exports, module) => {
      	module.exports = {
      		list: require_list(),
      		map: require_map(),
      		babel: "not run"
      	};
      }));"
    `);
  });

  it("still run Babel on the dependency's JS", async () => {
    const code = await prebundle(await optimizeDepsPlugins([markRun]));

    expect(code).toMatchInlineSnapshot(`
      "var require_list = /* @__PURE__ */ __commonJSMin(((exports, module) => {
      	module.exports = ["list-item"];
      }));
      var require_map = /* @__PURE__ */ __commonJSMin(((exports, module) => {
      	module.exports = { "key": "map-value" };
      }));
      var require_json_dependency = /* @__PURE__ */ __commonJSMin(((exports, module) => {
      	module.exports = {
      		list: require_list(),
      		map: require_map(),
      		babel: "run"
      	};
      }));"
    `);
  });

  it('prebundle an ESM dependency that imports JSON, with and without an import attribute', async () => {
    const code = await prebundle(await optimizeDepsPlugins(), 'json-esm');

    expect(code).toMatchInlineSnapshot(`
      "var list_default = ["list-item"];
      var map_default = { key: "map-value" };
      var json_esm_default = {
      	list: list_default,
      	map: map_default,
      	babel: "not run"
      };"
    `);
  });

  it("still run Babel on the ESM dependency's JS", async () => {
    const code = await prebundle(await optimizeDepsPlugins([markRun]), 'json-esm');

    expect(code).toMatchInlineSnapshot(`
      "var list_default = ["list-item"];
      var map_default = { key: "map-value" };
      var json_esm_default = {
      	list: list_default,
      	map: map_default,
      	babel: "run"
      };"
    `);
  });
});
