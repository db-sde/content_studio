import { useEffect, useState } from 'react';

// Loads one thing by id when a screen opens: { data, at, error, loading, reload }. `at` is when it
// arrived. `load` must be the same function on every render. `reload` keeps showing what's there.
export function useLoad(load, id) {
  const [state, setState] = useState({ data: null, at: null, error: null, loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    load(id).then(
      data => { if (current) setState({ data, at: Date.now(), error: null, loading: false }); },
      error => { if (current) setState(s => ({ ...s, error, loading: false })); }
    );
    return () => { current = false; };
  }, [load, id, attempt]);

  const reload = () => {
    setState(s => ({ ...s, error: null, loading: true }));
    setAttempt(n => n + 1);
  };
  return { ...state, reload };
}
