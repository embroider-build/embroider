import { posix } from 'path';
import { exports as resolveExports } from 'resolve.exports';
import memoize from 'mem';

type PkgJSON = { name: string; version: string; exports?: Exports };
type Exports = string | string[] | null | { [key: string]: Exports };

/**
 * An util to find a string value in a nested JSON-like structure.
 *
 * Receives an object (a netsted JSON-like structure) and a matcher callback
 * that is tested against each string value.
 *
 * When a value is found, returns an object containing a `value` and a `key`.
 * The key is one of the parent keys of the found value — the one that starts
 * with `.`.
 *
 * When a value is not found, returns `undefined`.
 */
export function _findPathRecursively(
  exportsObj: Exports,
  matcher: (path: string) => boolean,
  key = '.'
): { key: string; value: Exports } | undefined {
  if (typeof exportsObj === 'string') {
    return matcher(exportsObj) ? { key, value: exportsObj } : undefined;
  }

  if (Array.isArray(exportsObj)) {
    const value = exportsObj.find(path => matcher(path));

    if (value) {
      return { key, value };
    } else {
      return undefined;
    }
  }

  if (exportsObj === null) {
    return undefined;
  }

  if (typeof exportsObj === 'object') {
    let result: { key: string; value: Exports } | undefined = undefined;

    for (const candidateKey in exportsObj) {
      if (!exportsObj.hasOwnProperty(candidateKey)) {
        return;
      }

      const candidate = _findPathRecursively(exportsObj[candidateKey], matcher, key);

      if (candidate) {
        result = {
          key: candidateKey,
          value: candidate.value,
        };

        break;
      }
    }

    if (result) {
      if (result.key.startsWith('./')) {
        if (key !== '.') {
          throw new Error(`exportsObj contains doubly nested path keys: "${key}" and "${result.key}"`);
        }

        return { key: result.key, value: result.value };
      } else {
        return { key, value: result.value };
      }
    } else {
      return undefined;
    }
  }

  throw new Error(`Unexpected type of obj: ${typeof exportsObj}`);
}

/*
  Takes a relativePath that is relative to the package root and produces its
  externally-addressable name.

  Returns undefined for a relativePath that is forbidden to be accessed from the
  outside.
*/
function _externalName(pkg: PkgJSON, relativePath: string): string | undefined {
  let { exports } = pkg;
  if (!exports) {
    return posix.join(pkg.name, relativePath);
  }

  const subpath = _findSubpath(pkg, exports, relativePath);

  return subpath === undefined ? undefined : posix.join(pkg.name, subpath);
}

function _findSubpath(pkg: PkgJSON, candidates: Exports, relativePath: string): string | undefined {
  const maybeKeyValuePair = _findPathRecursively(candidates, candidate => _matches(candidate, relativePath));

  if (!maybeKeyValuePair) {
    return undefined;
  }

  const { key, value } = maybeKeyValuePair;

  if (typeof value !== 'string') {
    throw new Error('Expected value to be a string');
  }

  const maybeResolvedPaths = resolveExports({ name: pkg.name, exports: { [value]: key } }, relativePath);

  if (!maybeResolvedPaths) {
    throw new Error(
      `Bug Discovered! \`_findPathRecursively()\` must always return a string value but instead it found a ${typeof value}. Please report this as an issue to https://github.com/embroider-build/embroider/issues/new`
    );
  }

  const [subpath] = maybeResolvedPaths;

  if (_isExcluded(pkg.exports, subpath)) {
    // A different key might still export the same file.
    const rest = { ...(candidates as { [key: string]: Exports }) };
    delete rest[key];
    return _findSubpath(pkg, rest, relativePath);
  }

  return subpath;
}

/*
  Node resolves a subpath using only the most specific key that matches it, and
  a `null` there means that the subpath isn't exported, even when a broader key
  like "./*" matches too.
*/
function _isExcluded(exports: PkgJSON['exports'], subpath: string): boolean {
  if (!exports || typeof exports !== 'object' || Array.isArray(exports)) {
    return false;
  }

  if (subpath in exports) {
    return exports[subpath] === null;
  }

  const [mostSpecific] = Object.keys(exports)
    .filter(key => key.includes('*') && _matches(key, subpath))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);

  return mostSpecific !== undefined && exports[mostSpecific] === null;
}

export const externalName = memoize(_externalName, {
  cacheKey: ([pkg, relativePath]) => `${pkg.name}::${pkg.version}::${relativePath}`,
});

function _regexEscape(input: string): string {
  return input.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');
}
const regexEscape = memoize(_regexEscape);

export function _matches(candidate: string, relativePath: string): boolean {
  let wildCardIndex = candidate.indexOf('*');

  if (~wildCardIndex) {
    return new RegExp(
      `^${regexEscape(candidate.substring(0, wildCardIndex))}.*${regexEscape(candidate.substring(wildCardIndex + 1))}$`
    ).test(relativePath);
  } else {
    return candidate === relativePath;
  }
}
