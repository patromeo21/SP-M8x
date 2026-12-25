import { useEffect, useState } from 'react';

/** Null where there is no screen to ask (the tests). */
const portraitQuery = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(orientation: portrait)') : null);

/** Whether the screen is upright, the same test the styles use. */
export function usePortrait(): boolean {
  const [portrait, setPortrait] = useState(() => portraitQuery()?.matches ?? false);
  useEffect(() => {
    const query = portraitQuery();
    if (!query) return undefined;
    const update = () => setPortrait(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return portrait;
}
