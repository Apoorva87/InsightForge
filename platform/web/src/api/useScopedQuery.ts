import { useEffect, useState } from 'react';
import { AcademyScope, ApiError, StaleResponseError, type QueryKey } from './client';

export type QueryState<T> =
  | { status: 'loading'; data?: undefined }
  | { status: 'ok'; data: T }
  | { status: 'unavailable'; data?: undefined }
  | { status: 'error'; data?: undefined; error: unknown };

/**
 * Runs a loader through the academy scope. A result is applied only while this effect is current and the
 * scope is still on the key's academy, so a late answer from a previous academy can't be shown.
 */
export function useScopedLoad<T>(scope: AcademyScope, key: QueryKey | null, load: (() => Promise<T>) | null,
  reloadToken = 0, initial?: () => T | undefined): QueryState<T> {
  const id = key ? JSON.stringify(key) : null;
  const [state, setState] = useState<{ id: string | null; value: QueryState<T> }>(() => {
    const cached = initial?.();
    return { id, value: cached !== undefined ? { status: 'ok', data: cached } : { status: 'loading' } };
  });

  useEffect(() => {
    if (!key || !load) return undefined;
    let live = true;
    const cached = initial?.();
    setState({ id, value: cached !== undefined ? { status: 'ok', data: cached } : { status: 'loading' } });
    load().then(
      (data) => {
        if (live && scope.academy === key[0]) setState({ id, value: { status: 'ok', data } });
      },
      (error) => {
        if (!live || error instanceof StaleResponseError) return;
        if (error instanceof ApiError && error.unavailable) setState({ id, value: { status: 'unavailable' } });
        else setState({ id, value: { status: 'error', error } });
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- id captures key; load is recreated each render
  }, [scope, id, reloadToken]);

  // While a new key is loading, never return the previous key's data.
  if (state.id !== id) return { status: 'loading' };
  return state.value;
}

export function useScopedQuery<T>(scope: AcademyScope, key: QueryKey | null, path: string | null, reloadToken = 0): QueryState<T> {
  return useScopedLoad<T>(scope, key, key && path ? () => scope.get<T>(key, path) : null, reloadToken,
    () => (key ? scope.peek<T>(key) : undefined));
}
