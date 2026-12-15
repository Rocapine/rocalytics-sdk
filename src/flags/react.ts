// A React hook over RocalyticsFlags, without importing React: the app hands over its own
// `useSyncExternalStore`, so this package keeps no dependency on react.

import type { RocalyticsFlags } from "./flags";

export interface ReactLike {
  useSyncExternalStore<S>(subscribe: (onChange: () => void) => () => void, getSnapshot: () => S): S;
}

/**
 * `const useFlag = createUseFlag(React, flags);` at module scope, then `useFlag(key, default)` in a
 * component: the flag's value, re-rendered when a flag is turned Off mid-session.
 */
export function createUseFlag(react: ReactLike, flags: RocalyticsFlags): <T>(key: string, defaultValue: T) => T {
  const subscribe = (onChange: () => void) => flags.onChange(onChange);
  const version = () => flags.version;
  return function useFlag<T>(key: string, defaultValue: T): T {
    react.useSyncExternalStore(subscribe, version);
    return flags.get(key, defaultValue);
  };
}
