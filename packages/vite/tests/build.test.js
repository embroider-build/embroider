import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'vite';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { fork } from 'child_process';

import { compatPrebuild } from '../src/build';

// The plugin forks ember-cli to build. Here it gets a fake child process instead.
vi.mock('child_process', () => {
  return {
    fork: vi.fn(),
  };
});

// The plugin locates ember-cli before forking it. Here that lookup always succeeds.
vi.mock('node:module', async importOriginal => {
  return {
    ...(await importOriginal()),
    createRequire: () => ({
      resolve: () => '/app/node_modules/ember-cli/lib/cli/index.js',
    }),
  };
});

function fakeWatchingBuild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

function reportFirstBuild(watchingBuild) {
  watchingBuild.emit('spawn');
  watchingBuild.stdout.emit('data', 'Build successful');
}

describe('@embroider/vite builder plugin', () => {
  let watchingBuild;
  let forkOptions;
  let server;

  beforeEach(async () => {
    // The plugin echoes the build's output.
    vi.spyOn(console, 'log').mockImplementation(() => {});

    watchingBuild = fakeWatchingBuild();
    fork.mockImplementation((_modulePath, _args, options) => {
      forkOptions = options;
      setImmediate(() => reportFirstBuild(watchingBuild));
      return watchingBuild;
    });

    server = await createServer({
      root: resolve(__dirname, 'fixtures/scripts'),
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      plugins: [compatPrebuild()],
    });
  });

  afterEach(async () => {
    await server.close();
    vi.restoreAllMocks();
  });

  it('keeps the watching build running while the dev server is open', () => {
    expect(forkOptions.signal.aborted).toBe(false);
  });

  it('stops the watching build when the dev server closes', async () => {
    await server.close();

    expect(forkOptions.signal.aborted).toBe(true);
  });

  it('takes the abort of the watching build as no failure', async () => {
    await server.close();

    // Node reports a child process stopped through its signal with an error named "AbortError".
    const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });

    expect(() => watchingBuild.emit('error', abortError)).not.toThrow();
  });
});
