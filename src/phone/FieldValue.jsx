import RichText from './RichText.jsx';
import { safeUrl } from './phoneLogic.js';

// One row of a list: its first filled column as the title, the others under it with their names.
function Row({ row, columns }) {
  const filled = columns.filter(c => (Array.isArray(row[c.key]) ? row[c.key].length : String(row[c.key]).trim()));
  const [first, ...rest] = filled;
  // "Exam Mode: Online" - two short values read best side by side.
  if (columns.length === 2 && filled.length === 2 && filled.every(c => typeof row[c.key] === 'string' && row[c.key].length <= 28)) {
    return <li className="ph-pair"><span>{row[first.key]}</span><span className="ph-strong">{row[rest[0].key]}</span></li>;
  }
  return (
    <li>
      <RowValue value={row[first.key]} title />
      {rest.map(c => <div key={c.key} className="ph-row-detail">{columns.length > 2 && <span className="ph-label">{c.label}</span>}<RowValue value={row[c.key]} /></div>)}
    </li>
  );
}

function RowValue({ value, title = false }) {
  if (Array.isArray(value)) return <ul className="ph-bullets">{value.map((v, i) => <li key={i}>{v}</li>)}</ul>;
  return title ? <p className="ph-strong ph-break">{value}</p> : <RichText text={value} />;
}

export function Questions({ rows }) {
  return rows.map((row, i) => (
    <details key={i} className="ph-question">
      <summary>{row.question || 'No question written'}</summary>
      <RichText text={row.answer || 'No answer written'} />
    </details>
  ));
}

// A field's content as it reads on the page: formatted text, a picture, or a list.
export default function FieldValue({ field }) {
  if (field.type === 'IMAGE') {
    const src = safeUrl(field.value);
    return src ? <img className="ph-picture" src={src} alt={field.label} loading="lazy" /> : <p className="ph-break">{field.value}</p>;
  }
  if (field.columns) {
    if (field.columns.some(c => c.key === 'question')) return <Questions rows={field.value} />;
    return <ul className="ph-list">{field.value.map((row, i) => <Row key={i} row={row} columns={field.columns} />)}</ul>;
  }
  return <RichText text={field.value} />;
}
