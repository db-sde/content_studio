import { createElement, Fragment, useMemo } from 'react';
import { safeUrl } from './phoneLogic.js';

// A draft's formatted text, drawn from a short list of allowed tags. The HTML is only read (DOMParser
// runs nothing), never put on the page as it is: the text comes from uploaded documents and AI.
const TAGS = {
  P: 'p', BR: 'br', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', UL: 'ul', OL: 'ol', LI: 'li',
  BLOCKQUOTE: 'blockquote', H1: 'h3', H2: 'h3', H3: 'h4', H4: 'h4', H5: 'h4', H6: 'h4', SUP: 'sup', SUB: 'sub'
};
const DROPPED = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'FORM', 'INPUT', 'BUTTON']);
// More columns than this don't fit a phone: each row becomes a block of "heading: value" lines.
const MAX_COLUMNS = 3;

function toReact(node, key) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.nodeType !== Node.ELEMENT_NODE || DROPPED.has(node.tagName.toUpperCase())) return null;
  const children = () => [...node.childNodes].map(toReact);
  if (node.tagName === 'TABLE') return tableOf(node, key);
  if (node.tagName === 'IMG') {
    const src = safeUrl(node.getAttribute('src'));
    return src ? <img key={key} src={src} alt={node.getAttribute('alt') || ''} loading="lazy" /> : null;
  }
  if (node.tagName === 'A') {
    const href = safeUrl(node.getAttribute('href'));
    return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{children()}</a> : <Fragment key={key}>{children()}</Fragment>;
  }
  const tag = TAGS[node.tagName];
  if (tag === 'br') return <br key={key} />;
  return tag ? createElement(tag, { key }, ...children()) : <Fragment key={key}>{children()}</Fragment>;
}

function tableOf(table, key) {
  const rows = [...table.rows].map(row => [...row.cells]);
  const width = Math.max(0, ...rows.map(r => r.length));
  if (!width) return null;
  const headed = rows[0].every(cell => cell.tagName === 'TH') || !!table.tHead;
  const head = headed ? rows[0] : null;
  const body = headed ? rows.slice(1) : rows;
  const inside = (cell) => [...cell.childNodes].map(toReact);
  if (width > MAX_COLUMNS) {
    return (
      <div key={key} className="ph-stacked">
        {body.map((row, i) => (
          <dl key={i}>{row.map((cell, j) => <div key={j}>{head?.[j] && <dt>{head[j].textContent}</dt>}<dd>{inside(cell)}</dd></div>)}</dl>
        ))}
      </div>
    );
  }
  return (
    <table key={key}>
      {head && <thead><tr>{head.map((cell, j) => <th key={j}>{inside(cell)}</th>)}</tr></thead>}
      <tbody>{body.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{inside(cell)}</td>)}</tr>)}</tbody>
    </table>
  );
}

export default function RichText({ text }) {
  const content = useMemo(() => {
    const value = String(text ?? '');
    // Plain text (most fields): shown with its own line breaks.
    if (!/<[a-z!/]/i.test(value)) return <p className="ph-plain">{value}</p>;
    return [...new DOMParser().parseFromString(value, 'text/html').body.childNodes].map(toReact);
  }, [text]);
  return <div className="ph-rich">{content}</div>;
}
