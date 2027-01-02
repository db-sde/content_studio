// What Content Studio does with a blog after its topic is approved, in order. One entry per stage (src/config/blogs.js):
//   stage, next    the stage it's for, and the one the blog goes to when all its steps are done
//   steps          ({ blog, done }) => the steps: [{ name, doing, run }]. It's asked again after each one, since the
//                  outline decides how many sections there are. `done`: what each finished step gave, by its name.
//                    name    never changes: a finished step is found by it
//                    doing   what the board says meanwhile: "Writing, 3 of 7"
//                    run     () => what the step gives, as plain data: it's stored
//   changes        ({ blog, done }) => what goes in the blog at the end
//   checks         ({ done }) => what the checks of it found, by kind (repositories/blogChecksRepo.js)
//
// `done.before` is there when a Senior sent the blog back to be written again: { note, title, body, faq, ... }, what
// should change and the blog as it was (blogDraftingRepo.js).
import { findCopies, pickForCopyscape } from '../ai/blogCopies.js';
import { partsOf, writeOutline, writePart, writeRest } from '../ai/blogDraft.js';
import { checkFacts } from '../ai/blogFactCheck.js';
import { suggestLinks } from '../ai/blogLinks.js';
import { findOverlap } from '../ai/blogOverlap.js';
import { copyscapeConfigured } from '../integrations/copyscape.js';
import { freeSlug } from '../repositories/blogsRepo.js';
import { cleanBlogHtml } from '../utils/blogHtml.js';
import { lookAtGoogle } from './google.js';
import { lookUp, questionsFor } from './material.js';
import { lookAtWeb } from './web.js';

const escaped = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A part that had figures nobody knows is written once more, as a step of its own: the first one is paid for.
const partName = (i) => `part ${i}`;
const againName = (i) => `part ${i} again`;
const textOfPart = (done, i) => (done[againName(i)] || done[partName(i)])?.html || '';

const bodyOf = (done) => cleanBlogHtml(partsOf(done.outline).map((part, i) => (
  `${part.heading ? `<h2>${escaped(part.heading)}</h2>` : ''}${textOfPart(done, i)}`
)).join(''));

function draftingSteps({ blog, done }) {
  const { before, google, research, web, outline } = done;
  // What our own pages have, and what other websites say.
  const withWeb = (found) => ({ ...found, web: web?.facts || [] });
  const material = done.material && withWeb(done.material);
  // Not once there's an outline: it would come too late.
  const ifNoOutline = (step) => (outline ? [] : [step]);
  const steps = [
    ...ifNoOutline({ name: 'google', doing: 'Looking at Google\'s top 10', run: () => lookAtGoogle(blog) }),
    { name: 'research', doing: 'Looking up our own facts', run: () => lookUp(questionsFor(blog, { note: before?.note })) },
    ...ifNoOutline({ name: 'web', doing: 'Reading what other websites say', run: () => lookAtWeb({ blog, google, facts: research.facts, note: before?.note }) }),
    { name: 'outline', doing: 'Making the outline', run: () => writeOutline({ blog, google, material: withWeb(research), before }) },
    { name: 'material', doing: 'Looking up facts for each section', run: () => lookUp(questionsFor(blog, { outline, note: before?.note })) }
  ];
  if (!outline) return steps;

  const parts = partsOf(outline);
  parts.forEach((part, i) => {
    const doing = `Writing, ${i + 1} of ${parts.length}`;
    const write = (wrong) => writePart({
      blog, outline, material, before, part, wrong, written: parts.slice(0, i).map((p, at) => ({ heading: p.heading, html: textOfPart(done, at) }))
    });
    const first = done[partName(i)];
    steps.push({ name: partName(i), doing, run: () => write(null) });
    if (first?.figuresToCheck.length) steps.push({ name: againName(i), doing, run: () => write(first) });
  });
  steps.push({ name: 'rest', doing: 'Writing the FAQ and SEO details', run: () => writeRest({ blog, google, outline, material, before, body: bodyOf(done) }) });
  return steps;
}

// The text that Content Studio wrote, as it was before anyone changed it: { body, faq }. Null when it never got that far.
export const draftedText = (done) => (done.outline ? { body: bodyOf(done), faq: done.rest?.faq || [] } : null);

async function finishedDraft({ blog, done }) {
  const { slug, ...rest } = done.rest;
  // A blog that's written again keeps its web address.
  return { title: done.outline.title, body: bodyOf(done), ...rest, ...(blog.slug ? {} : { slug: await freeSlug(slug, blog.id) }) };
}

// For a person who takes over a draft that Content Studio couldn't finish: what's written so far, with the headings of what
// isn't. Nothing when the blog had a text already.
export const draftSoFar = ({ blog, done }) => (blog.body || !done.outline ? {} : { title: done.outline.title, body: bodyOf(done) });

// Copyscape is paid for every search, so its rule picks the drafts first. getCopyscapeHistory counts these two steps, by their
// names. A draft that wasn't picked says so.
const LOOKING = 'Looking for the text on other websites';
const copyscapeSteps = ({ blog, done }) => (copyscapeConfigured() ? [
  { name: 'pick', doing: LOOKING, run: () => pickForCopyscape() },
  ...(done.pick?.check ? [{ name: 'copies', doing: LOOKING, run: () => findCopies({ blog }) }] : [])
] : []);
const copiesIn = ({ pick, copies }) => copies || (pick && !pick.check ? { picked: false } : null);

export const DRAFTING = [
  { stage: 'drafting', next: 'checks', steps: draftingSteps, changes: finishedDraft },
  {
    stage: 'checks', next: 'senior_review',
    steps: ({ blog, done }) => [
      { name: 'facts', doing: 'Checking the facts', run: () => checkFacts({ blog, passages: done.material?.passages, webFacts: done.web?.facts || [] }) },
      { name: 'links', doing: 'Looking for pages to link to', run: () => suggestLinks({ blog }) },
      { name: 'overlap', doing: 'Comparing it with our own pages', run: () => findOverlap({ blog }) },
      ...copyscapeSteps({ blog, done })
    ],
    changes: () => ({}),
    checks: ({ done }) => ({ facts: done.facts, links: done.links, overlap: done.overlap, ...(copiesIn(done) ? { copies: copiesIn(done) } : {}) })
  }
];
