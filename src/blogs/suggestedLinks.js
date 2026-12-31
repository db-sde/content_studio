import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { addressKey } from '../config/blogs.js';
import { wholeWords } from '../utils/wholeWords.js';
import { linesIn, overlap, placesIn } from './textPlaces.js';

// The links that Content Studio suggests (server/ai/blogLinks.js), in the blog as it is now. Accepting one puts an ordinary
// link in the text, so whether it's accepted is simply read there: undo takes it back, too.

// Every link in the text: [{ href, from, to }]. One that's half bold is still one.
function linksIn(doc) {
  const links = [];
  doc.descendants((node, pos) => {
    const mark = node.isInline && node.marks.find(m => m.type.name === 'link');
    if (!mark) return;
    const last = links.at(-1);
    if (last?.to === pos && last.href === mark.attrs.href) last.to = pos + node.nodeSize;
    else links.push({ href: mark.attrs.href, from: pos, to: pos + node.nodeSize });
  });
  return links;
}

// Each suggestion with its `status`, and with `at` where it is in the text:
//   accepted   its page is linked in the text. `live` says whether that page still is
//   open       a person has to decide
//   dropped    they didn't want it
//   gone       it can't be put in any more: its words were changed or linked to something else, or its page isn't live
export function linksNow(links, doc) {
  const there = linksIn(doc);
  const lines = linesIn(doc).filter(line => !line.heading);
  const taken = [...there];
  return links.map(link => {
    const accepted = there.find(l => addressKey(l.href) === addressKey(link.url));
    if (accepted) return { ...link, status: 'accepted', at: { from: accepted.from, to: accepted.to } };
    if (link.dropped) return { ...link, status: 'dropped' };
    // Its own line comes first. When that was changed, it's any other place with its words.
    const sought = wholeWords(link.words);
    const at = link.live && [...lines.filter(line => line.text === link.line), ...lines]
      .flatMap(line => placesIn(line, sought)).find(place => !taken.some(other => overlap(place, other)));
    if (!at) return { ...link, status: 'gone' };
    taken.push(at);
    return { ...link, status: 'open', at };
  });
}

// ---------------------------------------------------------------- in the editor

const key = new PluginKey('suggestedLinks');

// The open ones are underlined in the text. The editor gets the suggestions with showSuggestions().
export const suggestedLinksPlugin = () => {
  const look = (links, doc) => {
    const now = linksNow(links, doc);
    const open = now.filter(link => link.status === 'open');
    return { links, now, marks: DecorationSet.create(doc, open.map(({ at }) => Decoration.inline(at.from, at.to, { class: 'suggested-link' }))) };
  };
  return new Plugin({
    key,
    state: {
      init: () => ({ links: [], now: [], marks: DecorationSet.empty }),
      apply: (tr, last) => {
        const links = tr.getMeta(key) || last.links;
        return tr.docChanged || links !== last.links ? look(links, tr.doc) : last;
      }
    },
    props: { decorations: (state) => key.getState(state)?.marks }
  });
};
export const showSuggestions = (tr, links) => tr.setMeta(key, links);
// What linksNow says about the text as it is in this moment.
export const suggestionsIn = (state) => key.getState(state)?.now || [];

// A change like any other: undo takes the link out again.
export const acceptLink = (state, { at, url }) => state.tr.addMark(at.from, at.to, state.schema.marks.link.create({ href: url }));
