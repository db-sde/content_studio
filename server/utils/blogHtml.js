import sanitizeHtml from 'sanitize-html';

// A blog's body as it's stored: only what its editor can make (src/blogs/blogExtensions.js). Everything else a
// paste brings along (colours, fonts, scripts) is left out.
export function cleanBlogHtml(html) {
  return sanitizeHtml(String(html || ''), {
    allowedTags: ['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'a', 'br', 'table', 'tbody', 'tr', 'th', 'td', 'span'],
    allowedAttributes: {
      a: ['href'],
      ol: ['start'],
      th: ['colspan', 'rowspan'],
      td: ['colspan', 'rowspan'],
      span: [{ name: 'data-locked', values: ['fact', 'keyword'] }]
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false
  }).trim();
}

const ENTITIES = { '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': '\'', '&amp;': '&' };
// A piece of it without tags, as it reads.
export const decoded = (html) => html.replace(/&(?:nbsp|lt|gt|quot|#39|amp);/g, e => ENTITIES[e]);
