import { useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { slugOf } from '../config/blogs';
import { SEO_TARGETS, lengthTone } from '../config/summaryPages';
import { keywordUse } from './blogText';
import { ChecksTab } from './ChecksTab';
import { FactsTab } from './FactsTab';
import { LinksTab } from './LinksTab';
import { KeywordList } from './parts';
import { card, input, label, link } from './styles';

function KeywordsTab({ fields, described, disabled, set }) {
  return (
    <>
      <p className="text-xs text-muted mb-4">Where each keyword is used, counted as you type.</p>
      <KeywordList keywords={fields.keywords} disabled={disabled} onChange={keywords => set({ keywords })}>
        {k => {
          if (!k.keyword.trim()) return null;
          const { times, places, advice } = keywordUse(k, fields, described);
          return (
            <div className="mt-1.5 text-[11px]">
              <p className="flex flex-wrap items-center gap-1">
                <span className="text-muted mr-1">Used {times} {times === 1 ? 'time' : 'times'}</span>
                {Object.entries(places).map(([place, used]) => (
                  <span key={place} className={`px-1.5 py-0.5 rounded-full ${used ? 'bg-green-soft text-green-success' : 'bg-off text-muted'}`}>
                    <span aria-hidden="true">{used ? '✓' : '–'}</span> {place}<span className="sr-only">{used ? ': used' : ': not used'}</span>
                  </span>
                ))}
              </p>
              {advice && <p className="mt-1 text-orange">{advice}</p>}
            </div>
          );
        }}
      </KeywordList>
    </>
  );
}

// The length of a text and whether search results would show all of it.
function Length({ field, text }) {
  const { min, max } = SEO_TARGETS[field];
  const tone = lengthTone(field, text);
  return <span className={`text-[11px] ${tone === 'over' ? 'text-danger font-semibold' : tone === 'ok' ? 'text-green-success' : 'text-muted'}`}>{text.length} · aim for {min} to {max}</span>;
}

function SeoTab({ fields, disabled, set }) {
  const id = useId();
  const setFaq = (index, patch) => set({ faq: fields.faq.map((q, i) => (i === index ? { ...q, ...patch } : q)) });
  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-baseline justify-between"><label className={label} htmlFor={`${id}-title`}>SEO title</label><Length field="seo_title" text={fields.seo_title} /></div>
        <input id={`${id}-title`} maxLength={200} value={fields.seo_title} disabled={disabled} onChange={e => set({ seo_title: e.target.value })} className={input} />
      </div>
      <div>
        <div className="flex items-baseline justify-between"><label className={label} htmlFor={`${id}-meta`}>Meta description</label><Length field="meta_description" text={fields.meta_description} /></div>
        <textarea id={`${id}-meta`} rows={3} maxLength={500} value={fields.meta_description} disabled={disabled} onChange={e => set({ meta_description: e.target.value })} className={input} />
      </div>
      <div>
        <div className="flex items-baseline justify-between">
          <label className={label} htmlFor={`${id}-slug`}>Web address (slug)</label>
          {!disabled && fields.title.trim() && <button type="button" className={`${link} text-[11px]`} onClick={() => set({ slug: slugOf(fields.title) })}>Make it from the title</button>}
        </div>
        <input id={`${id}-slug`} maxLength={100} value={fields.slug} disabled={disabled} onChange={e => set({ slug: e.target.value })} onBlur={() => { if (slugOf(fields.slug) !== fields.slug) set({ slug: slugOf(fields.slug) }); }} className={input} />
        <p className="text-[11px] text-muted mt-1">/blog/{slugOf(fields.slug) || '…'}/</p>
      </div>
      <div>
        <label className={label} htmlFor={`${id}-summary`}>Summary</label>
        <textarea id={`${id}-summary`} rows={3} maxLength={2000} value={fields.summary} disabled={disabled} onChange={e => set({ summary: e.target.value })} className={input} />
      </div>
      <div>
        <h3 className="text-xs font-semibold text-navy mb-2">FAQ</h3>
        <ol className="space-y-3">
          {fields.faq.map((q, i) => (
            <li key={i} className="flex gap-2">
              <div className="flex-1 space-y-1.5">
                <input aria-label={`Question ${i + 1}`} placeholder="Question" maxLength={300} value={q.question} disabled={disabled} onChange={e => setFaq(i, { question: e.target.value })} className={input} />
                <textarea aria-label={`Answer ${i + 1}`} placeholder="Answer" rows={2} maxLength={3000} value={q.answer} disabled={disabled} onChange={e => setFaq(i, { answer: e.target.value })} className={input} />
              </div>
              {!disabled && (
                <button type="button" aria-label={`Remove question ${i + 1}`} className="self-start p-1.5 text-muted hover:text-danger" onClick={() => set({ faq: fields.faq.filter((_, j) => j !== i) })}>
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ol>
        {!disabled && <button type="button" className={`${link} mt-2 text-xs inline-flex items-center gap-1`} onClick={() => set({ faq: [...fields.faq, { question: '', answer: '' }] })}><Plus className="w-3.5 h-3.5" aria-hidden="true" />Add question</button>}
      </div>
    </div>
  );
}

const TABS = [['facts', 'Fact check'], ['links', 'Internal links'], ['checks', 'Checks'], ['keywords', 'Keywords'], ['seo', 'SEO']];

// `described`: what blogText.js says about the text as it is now. `claims`: what factCheck.js says about it, of which
// `toLookAt` need a person. `factCheck`: the check itself (useCheck.js). `links` and `linkSearch`: the same for the
// suggested links (suggestedLinks.js), of which `toDecide` are open. `overlap` and `repeats`: the same for the comparison
// with our own pages (repeats.js). `copying`: the same for other websites (CopiesSection.jsx). `missing`: the keywords that aren't in the text. `onShow`: shows a place in the text.
export function SideTabs({ fields, described, disabled, set, claims, toLookAt, factCheck, links, toDecide, linkSearch, overlap, repeats, copying, missing, onShow, onAcceptLink, onDropLink }) {
  const [tab, setTab] = useState('facts');
  const waiting = { facts: [toLookAt, 'to look at'], links: [toDecide, 'to decide'], checks: [repeats.parts.filter(p => p.look).length + (copying.copied?.look ? 1 : 0) + (described.text.trim() ? missing.length : 0), 'to look at'] };
  const showOr = (item) => (item.at ? onShow(item.at) : setTab('seo'));
  return (
    <section className={`${card} p-4`} aria-label="About this blog">
      <div className="flex flex-wrap gap-x-3 border-b border-border mb-4">
        {TABS.map(([key, name]) => (
          <button
            key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}
            className={`pb-2 -mb-px text-xs font-semibold border-b-2 ${tab === key ? 'text-orange border-orange' : 'text-muted border-transparent hover:text-navy'}`}
          >
            {name}{waiting[key]?.[0] > 0 && <span className="ml-1 px-1.5 rounded-full bg-orange-soft text-orange text-[11px]">{waiting[key][0]}<span className="sr-only"> {waiting[key][1]}</span></span>}
          </button>
        ))}
      </div>
      {tab === 'facts' && <FactsTab factCheck={factCheck} claims={claims} disabled={disabled} onShow={showOr} />}
      {tab === 'links' && <LinksTab search={linkSearch} links={links} disabled={disabled} onShow={onShow} onAccept={onAcceptLink} onDrop={onDropLink} />}
      {tab === 'checks' && <ChecksTab overlap={overlap} repeats={repeats} copying={copying} keywords={fields.keywords.filter(k => k.keyword.trim())} missing={missing} disabled={disabled} onShow={showOr} />}
      {tab === 'keywords' && <KeywordsTab fields={fields} described={described} disabled={disabled} set={set} />}
      {tab === 'seo' && <SeoTab fields={fields} disabled={disabled} set={set} />}
    </section>
  );
}
