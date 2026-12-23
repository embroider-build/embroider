import { defineConfig } from 'vitest/config';

// Runs the whole suite against one of the installed versions of rollup.
function project(name, alias = {}) {
  return {
    resolve: {
      // Prefer source even when compiled files exists (vi.mock can't intercept)
      extensions: ['.ts', '.js'],
      alias,
    },
    test: {
      name,
      include: ['**/*.test.ts'],
    },
  };
}

// rollup 5 needs node 22.22, and we still support older versions of node
let [major, minor] = process.versions.node.split('.').map(Number);
let canRunRollup5 = major > 22 || (major === 22 && minor >= 22);

export default defineConfig({
  test: {
    projects: [
      project('rollup'),
      ...(canRunRollup5 ? [project('rollup-5', { rollup: 'rollup-5' })] : []),
    ],
  },
});
