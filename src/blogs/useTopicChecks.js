import { useState } from 'react';
import { getTopicChecks } from '../services/blogsClient';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';

// Only while the topic is being looked into, which takes a minute or two.
const ASK_EVERY_MS = 5000;

// For the minutes after an update in which the server is still the one from before, which says nothing about topics.
const NOT_KNOWN = { on: false, here: false, threshold: 60, competitors: [], checkPriceInr: 0, research: null };

// What's known about an open topic (topicPage in server/blogTopics/page.js), asked again until that's complete. `onFinished`: loads the
// blog again, whose keywords are filled in by then. `isUnsaved()`: whether the page has something that isn't saved. `show` takes a newer
// answer.
export function useTopicChecks(blog, { onFinished, isUnsaved }) {
  const [checks, show] = useState(blog.topicChecks || NOT_KNOWN);
  const { research } = checks;
  const open = blog.stage === 'topic_suggested' && !!research && !research.finishedAt;
  useActivePolling(async () => {
    let now;
    try {
      now = await getTopicChecks(blog.id);
    } catch {
      return; // asked again in a moment
    }
    // While nobody works on it, a person may be typing in the page. What they have isn't taken away from them.
    if (now.research?.finishedAt && (research.running || !isUnsaved())) onFinished();
    else show(now);
  }, research?.running ? ASK_EVERY_MS : LIST_POLL_INTERVAL_MS, { enabled: open, immediate: false });
  return { ...checks, show };
}
