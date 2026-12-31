import { useState } from 'react';
import { useToast } from '../context/ToastContext';
import { useActivePolling } from '../utils/useActivePolling';

// Only while a check is running, which takes a minute or two.
const ASK_EVERY_MS = 5000;

// A check of an open blog (the fact check, the search for links, the comparison with our own pages or the one with other
// websites), with `again` to have it made of the text as it is now. `first`: how it stood when the blog was opened. `start`
// saves the blog and starts it, `ask` answers with { check, costInr }, and `onCost` hears what the blog has cost so far.
export function useCheck(first, { start, ask, onCost }) {
  const [check, setCheck] = useState(first);
  const [starting, setStarting] = useState(false);
  const toast = useToast();

  useActivePolling(async () => {
    try {
      const now = await ask();
      setCheck(now.check);
      onCost(now.costInr);
    } catch { /* asked again in a moment */ }
  }, ASK_EVERY_MS, { enabled: !!check?.running, immediate: false });

  const again = async () => {
    setStarting(true);
    try {
      setCheck(await start());
    } catch (e) {
      toast.error(e.message);
    } finally {
      setStarting(false);
    }
  };
  return { check, setCheck, running: starting || !!check?.running, again };
}
