import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CompatAppBuilder } from '../src/compat-app-builder';

describe(`content-for 'config-module' error`, () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'config-module-error-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'my-app' }));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('tells the user to move the code to app/config/environment.js', () => {
    let builder = {
      compatApp: { root, options: { useAddonConfigModule: true } },
      configTree: { readConfig: () => ({ modulePrefix: 'my-app' }) },
    };
    let addContentForConfig = (CompatAppBuilder.prototype as any).addContentForConfig;

    expect(() =>
      addContentForConfig.call(builder, { '/index.html': { 'config-module': 'return addonConfig;' } })
    ).toThrow('add it to app/config/environment.js');
  });
});
