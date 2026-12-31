import { Extension, Mark, createDocument, getSchema } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { TableKit } from '@tiptap/extension-table';
import { Plugin } from '@tiptap/pm/state';
import { brokenBy } from './lockedParts.js';
import { suggestedLinksPlugin } from './suggestedLinks.js';

// What a blog's text can hold. The server keeps exactly the same (server/utils/blogHtml.js).

// Put on a change that may alter protected parts.
export const UNLOCK = 'unlock';

// A protected part. A change that would alter one is refused, and the editor sends out "blocked" with the parts in
// the way. Undo and redo always work: they only go back to how the text already was.
const Locked = Mark.create({
  name: 'locked',
  inclusive: false,
  addAttributes() {
    return { kind: { default: 'fact', parseHTML: el => el.getAttribute('data-locked'), renderHTML: ({ kind }) => ({ 'data-locked': kind }) } };
  },
  parseHTML() {
    return [{ tag: 'span[data-locked="fact"]' }, { tag: 'span[data-locked="keyword"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0];
  },
  addProseMirrorPlugins() {
    const { editor } = this;
    return [new Plugin({
      filterTransaction(tr) {
        if (!tr.docChanged || tr.getMeta(UNLOCK) || tr.getMeta('history$')) return true;
        const broken = brokenBy(tr);
        if (broken.length) editor.emit('blocked', broken);
        return !broken.length;
      }
    })];
  }
});

// Shows the suggested links in the text. They aren't part of it until someone accepts them.
const SuggestedLinks = Extension.create({ name: 'suggestedLinks', addProseMirrorPlugins: () => [suggestedLinksPlugin()] });

export const blogExtensions = [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    link: { openOnClick: false, protocols: ['http', 'https', 'mailto'], defaultProtocol: 'https' },
    blockquote: false, code: false, codeBlock: false, horizontalRule: false, strike: false, underline: false
  }),
  TableKit.configure({ table: { resizable: false } }),
  Placeholder.configure({ placeholder: 'Write the blog here, or paste it in.' }),
  Locked,
  SuggestedLinks
];

// The editor keeps an empty line at the end to type on, after a list or a table. It isn't part of the blog, so it's
// put there on opening (added later, it would be the first thing Undo takes away) and left out of what's stored.
export const contentOf = (body) => (!body || body.endsWith('</p>') ? body : `${body}<p></p>`);
export const bodyOf = (editor) => editor.getHTML().replace(/(<p><\/p>)+$/, '');

// A blog's text as the editor would have it, where there's no editor.
export const docOf = (body) => createDocument(body, getSchema(blogExtensions));
