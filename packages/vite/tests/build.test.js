/* eslint-disable-next-line import/no-extraneous-dependencies */
import { it, expect, describe, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, outputFileSync, realpathSync, removeSync } from 'fs-extra';
import { tmpdir } from 'os';
import { join } from 'path';
import { emberBuild } from '../src/build';

describe('emberBuild', () => {
  let dir;

  function setupEmberCLI(bin) {
    outputFileSync(join(dir, 'node_modules/ember-cli/package.json'), '{ "main": "lib/cli/index.js" }');
    outputFileSync(join(dir, 'node_modules/ember-cli/lib/cli/index.js'), '');
    outputFileSync(join(dir, 'node_modules/ember-cli/bin/ember'), bin);
  }

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'embroider-vite-build-')));
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    removeSync(dir);
  });

  it('resolves when ember-cli succeeds', async () => {
    setupEmberCLI('process.exit(0);');
    await expect(emberBuild('build', 'production', undefined)).resolves.toBeUndefined();
  });

  it('rejects with an error when ember-cli fails', async () => {
    setupEmberCLI('process.exit(1);');
    await expect(emberBuild('build', 'production', undefined)).rejects.toEqual(new Error('ember build failed'));
  });
});
