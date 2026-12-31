import { Pencil } from 'lucide-react';
import FieldValue from './FieldValue.jsx';
import { Badge } from './parts.jsx';
import { heroChips, pageTypeOf, safeUrl } from './phoneLogic.js';

const EditedMark = () => <p className="ph-edited"><Pencil size={13} aria-hidden="true" />Edited in review</p>;

// How long a search result's line may be before Google cuts it.
const SEO_LIMITS = { seo_title: ['SEO title', 60], meta_description: ['Meta description', 160] };
export function SeoLine({ field }) {
  const [label, limit] = SEO_LIMITS[field.key];
  const length = field.value.trim().length;
  return (
    <div className="ph-seo">
      <p className={field.key === 'seo_title' ? 'ph-strong ph-break' : 'ph-break'}>{field.value}</p>
      <p className={`ph-small ${length > limit ? 'ph-over' : 'ph-muted'}`}>{label} · {length} of {limit}</p>
    </div>
  );
}

function Section({ title, edited, children }) {
  return (
    <section className="ph-section">
      <h3 className="ph-label">{title}</h3>
      {children}
      {edited && <EditedMark />}
    </section>
  );
}

const HERO_TEXT = ['hero_description', 'specialization_hero_description'];
const NAMES = ['university_name', 'university_full_name', 'program_name', 'spec_name'];

// The page in the order a visitor reads it. Only what's filled in, and not the notes kept for the AI.
export function AsThePage({ page }) {
  const sections = page.sections.map(s => ({ ...s, fields: s.fields.filter(f => f.filled && !f.internal) })).filter(s => s.fields.length);
  const basics = sections.find(s => s.id === 'basic_info')?.fields || [];
  const hero = basics.find(f => HERO_TEXT.includes(f.key));
  const picture = safeUrl(basics.find(f => f.key === 'hero_image')?.value);
  const facts = basics.filter(f => f !== hero && f.key !== 'hero_image' && !NAMES.includes(f.key));

  return (
    <article className="ph-card ph-page">
      <div className="ph-hero">
        <p className="ph-hero-type">{pageTypeOf(page.pageType).noun}</p>
        <h2>{page.title}</h2>
        {page.university && <p className="ph-hero-text">{page.university}</p>}
        {hero && <p className="ph-hero-text">{hero.value}</p>}
        <div className="ph-hero-chips">{heroChips(basics).map(text => <span key={text} className="ph-badge">{text}</span>)}</div>
        {basics.some(f => f.edited && !facts.includes(f)) && <EditedMark />}
      </div>
      {picture && <img className="ph-picture" src={picture} alt="Hero" loading="lazy" />}
      {facts.length > 0 && (
        <Section title="Key facts" edited={facts.some(f => f.edited)}>
          <dl className="ph-facts">{facts.map(f => <div key={f.key}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
        </Section>
      )}
      {sections.filter(s => s.id !== 'basic_info').map(section => {
        const heading = section.fields.find(f => f.heading);
        return (
          <Section key={section.id} title={section.title} edited={section.fields.some(f => f.edited)}>
            {heading && <h4 className="ph-heading">{heading.value}</h4>}
            {section.fields.filter(f => f !== heading).map(f => {
              if (SEO_LIMITS[f.key]) return <SeoLine key={f.key} field={f} />;
              // A sentence reads as a paragraph; a short fact needs its name beside it.
              if (f.type === 'TEXT_INPUT' && f.value.length <= 60) return <dl key={f.key} className="ph-facts"><div><dt>{f.label}</dt><dd>{f.value}</dd></div></dl>;
              return <FieldValue key={f.key} field={f} />;
            })}
          </Section>
        );
      })}
    </article>
  );
}

// Every field by its name in the editor, empty ones too.
export function FieldByField({ page }) {
  return page.sections.map(section => (
    <section key={section.id} className="ph-card ph-fields">
      <h2 className="ph-fields-title">{section.title}</h2>
      {section.fields.map(field => (
        <div key={field.key} className="ph-field">
          <div className="ph-field-name">
            <h3 className="ph-label">{field.label}</h3>
            {field.missing && <Badge tone="r">{field.filled ? 'Needs fixing' : 'Missing'}</Badge>}
            {field.edited && <Badge tone="a">Edited in review</Badge>}
            {field.internal && <Badge>Not published</Badge>}
          </div>
          {field.filled ? <FieldValue field={field} /> : <p className="ph-faint-text">Empty</p>}
        </div>
      ))}
    </section>
  ));
}
