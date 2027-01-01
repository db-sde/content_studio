// What's known about a topic, as its page shows it (src/blogs/TopicPage.jsx).
import { usdToInr } from '../ai/pricing.js';
import { config } from '../config.js';
import { dataForSeoConfigured } from '../integrations/dataForSeo.js';
import { getTopic, getTopicSettings } from '../repositories/blogTopicsRepo.js';
import { ownTopicPriceUsd } from '../../src/config/topics.js';

// `on`: whether topics are looked into at all. `here`: this server can do it right away. Without DataForSEO's login it's left to the
// job at Google. `threshold`: from which probability on a topic is worth writing, in percent.
export const topicState = ({ threshold }) => ({ on: config.blogs.topics, here: dataForSeoConfigured(), threshold });

// { on, here, threshold, competitors, checkPriceInr, research }. `research` is null when the topic was never looked into; otherwise it's
// what getTopic gives, with the top 10 in place of all that Google's step has.
export async function topicPage(blogId) {
  const [topic, settings] = await Promise.all([getTopic(blogId), getTopicSettings()]);
  const research = topic && { ...topic, steps: { ...topic.steps, ...(topic.steps.google ? { google: shownOf(topic.steps.google) } : {}) } };
  return { ...topicState(settings), competitors: settings.competitors, checkPriceInr: Math.ceil(usdToInr(ownTopicPriceUsd())), research };
}
const shownOf = ({ lookedAt, searches, questions, length, competitors }) => ({ lookedAt, results: searches[0]?.results || [], questions, length, competitors });
