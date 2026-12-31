import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
export function useSyncExternalStoreWithSelector(subscribe, get, server, select, equal) {
  const last = useRef(null);
  const [now, first] = useMemo(() => {
    let memo;
    const wrap = (read) => () => {
      const snap = read();
      if (memo && Object.is(memo.snap, snap)) return memo.value;
      let value = select(snap);
      const was = memo ? memo : last.current;
      if (equal && was && equal(was.value, value)) value = was.value;
      memo = { snap, value };
      return value;
    };
    return [wrap(get), wrap(server ?? get)];
  }, [get, server, select, equal]);
  const value = useSyncExternalStore(subscribe, now, first);
  useEffect(() => {
    last.current = { value };
  });
  return value;
}
export default { useSyncExternalStoreWithSelector };
