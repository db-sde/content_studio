import { link } from './styles';

// The pages on other websites that a fact comes from, each with the sentence that says it: the person compares it themself.
// `sources`: [{ title, site, url, quote, official }].
export function WebSources({ sources }) {
  return (
    <ul className="space-y-1.5">
      {sources.map(({ title, site, url, quote, official }) => (
        <li key={url} className="wrap-break-word">
          {official ? 'Official website' : 'Website'}: <a className={link} href={url} target="_blank" rel="noreferrer" title={title}>{site}</a>
          <q className="block">{quote}</q>
        </li>
      ))}
    </ul>
  );
}
