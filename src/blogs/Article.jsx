// A blog as its readers see it: what's above and below the text. `phone`: as wide as on a phone.
const sides = (phone) => (phone ? 'px-4.5' : 'px-6 sm:px-11');
const monthOf = (iso) => new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

export function ArticleTop({ title, summary, readingTime, updatedAt, phone = false }) {
  return (
    <div className={`${sides(phone)} ${phone ? 'pt-6' : 'pt-8'}`}>
      <h1 className={`${phone ? 'text-2xl' : 'text-3xl'} font-bold text-navy wrap-break-word`}>{title}</h1>
      <p className="text-xs text-muted mt-2">{readingTime} · Updated {monthOf(updatedAt)}</p>
      {summary && <p className="mt-4 text-sm text-muted whitespace-pre-line">{summary}</p>}
      <p className="mt-5 rounded-xl bg-off border border-border px-4 py-8 text-center text-xs text-muted">The writer adds images in WordPress</p>
    </div>
  );
}

export const Faq = ({ faq, phone = false }) => faq.length > 0 && (
  <section className={`blog-text ${sides(phone)} pb-10`}>
    <h2>Frequently asked questions</h2>
    {faq.map((q, i) => <div key={i}><h3>{q.question}</h3><p className="whitespace-pre-line">{q.answer}</p></div>)}
  </section>
);
