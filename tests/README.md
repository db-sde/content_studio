# Tests and safety limits

Two production incidents shaped this suite. The Anthropic balance ran out mid-work with nothing
warning anyone. Later the Neon database hit its monthly data-transfer quota, almost entirely from
endpoints that every open tab polls. The tests check app logic, and also that nothing quietly brings
either problem back.

```bash
npm test             # Node: app logic, usage budgets, limits, guards (in-memory Postgres, ~1-2 min)
npm run test:python  # image_pipeline: image counts, paid-call shape, retries, file size
npm run check        # lint + Node tests + production build: run before pushing
```

CI (`.github/workflows/ci.yml`) runs all of this on every push to `main` and every pull request.

## Safe by construction

- **No real database.** The real app (routes, auth, migration runner) runs against
  [PGlite](https://pglite.dev), which is real Postgres compiled to WebAssembly and created fresh
  for each test file. Neon is never touched.
- **No real keys.** `tests/helpers/env.js` stops the real `.env` from loading and blanks every
  API key.
- **No network.** Any request that isn't to `127.0.0.1` throws and is recorded, and each suite
  asserts that none happened. A test can't accidentally call Anthropic, OpenAI, fal.ai,
  Cloudinary or WordPress. The Python suite blocks `httpx` the same way and uses the free mock
  provider.

## What each file protects

| File | Protects |
|---|---|
| `api.workflow.test.js` | Who may edit, send, delete and assign; the review chain; authorship; duplicate detection; which notifications go to whom |
| `universities.test.js` | The shared university list: which typed names are matched and which are left to a person; Admin-only changes; a draft's id and name staying in step; no sending on without a university from the list; duplicates by id; the one-time matching script |
| `reviewOnPhone.test.js` | The Admin's phone screens for pages: Admin-only; what's waiting to be approved or published; which parts are marked as edited in review; the check before publishing (new page, update and what changes, another page at that address, deleted page, staging or live) and that it changes nothing on WordPress; approvals and publishes recorded; the queue poll's database budget |
| `knowledgeBase.test.js` | The knowledge base's tables: one page per document, deleting a draft still works, search by meaning and by words, no fact stored twice, spending kept on record |
| `kbDocuments.test.js` | The knowledge base's documents, with a stand-in Google: which university and program each one is about (on the real content sheet's 806 rows, and by title), unclear ones left to a person; only new, edited or relabelled documents read again; ones that can't be opened listed with the reason; a locked folder or a changed sheet never marking pages as removed; Google being busy, refusing or not accepting the login |
| `kbSearch.test.js` | The knowledge base's search, with a stand-in Google and Gemini: documents cut at their headings with nothing lost, paid for again only when their text changes; a failed one tried again later without stopping the others; a wrong key, an outage or the daily limit ending the run; 14 questions each finding their own university's and program's section first, and nothing from another university |
| `kbFacts.test.js` | The knowledge base's facts, with a stand-in Claude: the same fee written in different ways counting as one; a fact having a source only when its sentence and figures are in the page; pages read again only when something about them changed; a person's check kept while the page still says it and gone when the value changes; pages that disagree shown as a conflict; an answer that's refused, cut off, garbled or never comes; the daily limit |
| `kbSync.test.js` | The knowledge base keeping itself up to date, with stand-ins for Google, Gemini, Claude and WordPress: an edited document read again at the next check, and only that one; everything compared once a day; a blog's row in the content sheet no reason to; one part failing without stopping the others; one server at a time; University pages taken from Content Studio, never twice; which pages are live, as WordPress has them; a page taken in when it's published; with a job at Google doing the syncs, the app only leaving word for it; the Admin's screen, for Admins only |
| `blogs.test.js` | Automated blogs: only the right person can move a blog, and only from the right stage; the Intern sees the board only; the second person to save the same blog is told and nothing is overwritten; pasted text cleaned, protected parts kept; hand-offs in the bell and Activity next to the pages' own; the board's database budget |
| `blogEditor.test.js` | The blog editor's rules: saving a moment after typing, one save at a time, none after a conflict; protected parts that can't be changed, cut or unmarked by accident; keyword counts and advice; whom a blog waits for; where the fact check's claims and the suggested links are in the text, also after a change |
| `blogReview.test.js` | The Admin's review of a blog, on the computer and the phone: approving and taking that back, for the Admin only; not while the Google Doc has changes that aren't pulled in, someone else changed the blog or a part is missing; an approved blog can't be changed; which links go to live pages of ours; "All clear" only when every check was made of this text and is fine; the phone's list of blogs and its badges, and blogs in its Activity |
| `blogStyle.test.js` | Learning how DegreeBaba writes: a sentence that a person put in other words is an example, before and after; a corrected figure, fact or keyword is only counted; nothing for what was only added, removed, moved or linked, for what Claude wrote itself, or for a blog that a person wrote; a blog that's sent twice counts once; the Style learning tab, for the Admin only |
| `blogStyleRules.test.js` | "Find the rules": Claude gets only the examples that count, and what it answers is a proposal, each rule new, changed or the same; the Admin turns it on, keeps the old version, or goes back to the rules before; the next blog follows the new rules and pages don't change; the Style Review for pages leaves them alone; nothing is learned twice; a failed try keeps what was found |
| `blogDocs.test.js` | The blogs' Google Docs, with a stand-in Google: a blog comes back from its Doc as it was; one folder and one Doc per blog, also when an answer gets lost or two runs overlap; what someone writes in the Doc is never written over, and is pulled in only by who may change the blog; problems shown and tried again |
| `blogSheet.test.js` | The blogs' rows in the content sheet, with a stand-in Google: one row per blog, also when an answer gets lost or two runs overlap; the team's own rows, and what people change in a blog's row, are left alone; rows sorted and columns moved; a login that may only read the sheet shown on the blog and tried again; nothing at all without its setting |
| `blogDraft.test.js` | Content Studio writes a blog, with a stand-in Claude: figures only from our own facts, a part with another one is written once more; the parts share one cached prefix; a Senior sends it back and the text before is kept; why it couldn't be written, and what still counts as paid |
| `blogDrafting.test.js` | Content Studio's own work on a blog: every finished step is stored and never done again, whatever stops it; one run at a time has a blog; a few tries, then it waits for a person; drafts stop before today's AI limit, so that the writers can go on; switched off, nothing is drafted or checked and a person writes |
| `blogFactCheck.test.js` | The fact check, with a stand-in Claude: every wrong figure comes out, also when Claude calls it right or leaves it out; which page says what, also in words; what our own pages disagree on is never right; one check at a time, a failed one keeps what was known, and a text changed since is known to be; of too many facts, the ones about its program come first |
| `blogLinks.test.js` | Links to our own pages, with a stand-in Claude and Gemini: only live pages are suggested, on words that are in the text and fit the page; nothing is asked while no page is live; dropped ones stay dropped; accepting one doesn't outdate the fact check |
| `blogOverlap.test.js` | Text that one of our pages or another unpublished blog has word for word, with a stand-in Gemini: a pasted paragraph is found, also on a page that isn't close by meaning, and a blog about the same thing stays clean; tables don't count; it works while the drafts are switched off; what a person rewrote is no repeat any more; keywords that aren't in the text |
| `blogCopies.test.js` | Text that other websites have, too, with a stand-in Copyscape: the websites and passages it finds, without our own; which drafts are checked by themselves (every one for 30 days, then 1 in 5 if all were clean); the Settings tab, for the Admin only; what each search costs is in the blog's cost and the day's limit; no credit, a wrong login or no answer never loses a blog or pays without end; what a person rewrote is no copy any more |
| `blogGoogle.test.js` | The brief of a blog, with a stand-in DataForSEO: Google India's top 10 for three keywords and what people ask, looked up once and before the outline; a result whose address Google hides isn't read; what it cost is in the blog's cost; no login, no credit or a busy service never loses a blog, and a search that Google gives an error for is left out, unless it's the primary keyword's |
| `blogWeb.test.js` | What a blog takes from other websites, with a stand-in DataForSEO and Claude: official websites are read first, forums and our own pages not at all; a fact holds when an official website says it or two others agree, and only if the page really has the sentence and the sentence the figure; our own facts go first; the fact check names the source, and a Senior looks at what isn't from an official website |
| `blogSection.test.js` | "Regenerate section": which section is meant, Claude gets our own facts (not the ones without a source or that our pages disagree on), figures that aren't in them are pointed out, nothing is saved, an unusable answer still counts as paid |
| `textEntities.test.js` | `&amp;` in names, headings and subject lists: decoded on import, opening, listing and publishing; never decoded into a tag; both spellings count as one page |
| `ai.pipeline.test.js` | The cost shape of AI generation, through the real routes with fake Claude/GPT clients: one prompt-cache warm-up per page, every field reading the same cached prefix (nothing per-field inside it), no GPT call for the SEO title/meta, at most 2 writes + 2 evaluations per field, empty or cut-off drafts rewritten once and never saved blank, and cached tokens priced correctly in every cost total |
| `api.usage.test.js` | Database-transfer budgets for polled endpoints (query count and bytes); caches never go stale; no-op saves don't write; cost totals stay a few rows |
| `limits.test.js` | Each limit really blocks: daily AI budget, image generations per hour, requests per user, failed sign-ins, outbound timeouts |
| `static-guards.test.js` | Scans the code. Fails if a new AI route skips the budget or rate limit, a paid image route skips the limiter, a route group skips the request limiter, a new `setInterval` bypasses the idle-aware poller, an outbound `fetch` has no timeout, the pool loses its statement timeout, or the image service starts requesting more than 1 image per call |
| `migrations.test.js` | The full migration chain builds from nothing, re-running it is a no-op, and the notification types in the database match the UI |
| `blogTopics.test.js` | Topics for the automated blogs: which keywords are the same question, the score, who counts as a competitor; an own topic's five checks and the monthly search, both going on after a problem without paying twice; only one of the job and the server works on a topic; the day's limit; what was suggested or rejected once doesn't come again |
| `frontend.test.js` | Heading, semester and bullet formatting that ends up in the published JSON; permission rules; minimum polling intervals |
| `publish.cycle.test.js` | The whole life of a University, then a Course and a Specialization page, through the real routes: facts typed, Generate All, senior, admin approval, published to a stand-in WordPress with the live site's field rules - and the course and specialization linked to their university/course on WordPress by themselves |
| `wordpress.test.js` | Publishing, against a fake WordPress that enforces the real site's rules (its live ACF field definitions in `tests/fixtures/`, "Invalid parameter(s): acf" for a wrong shape or an unknown repeater column, `acf` dropped on create): a fully filled draft gets through; pages are created as drafts, then filled and made live; Linked University/Course become post IDs; whatever has no place is reported, not sent; a half-made page is reused on retry; only our own headers go out; each failure names its fix |
| `config.test.js` | Limits fall back to safe defaults when an env var is missing or mistyped |
| `image_pipeline/tests/` | Images per page type (university 0, blog 4, others 1); exactly 1 image per FLUX call on the dev model with a timeout; retry ceiling; stored file ≤ 100 KB; overlay text correctness |

## What an AI page costs, and why

A page's fields are written by Claude Sonnet 5 and the narrative ones scored by GPT-4o. Most of each
call is the same for every field on the page: the style profile and the page's facts. So:

- **Prompt caching.** That shared part is sent as a cached prefix (`anthropicProvider.complete`),
  billed at a tenth of the input price after the first call. One warm-up call (`max_tokens: 0`)
  writes it before the fields start in parallel. Anything per-field goes after it, and nothing
  that changes per request may go inside it, or every call pays full price again with no error.
  The GPT prompt puts the facts first for the same reason: OpenAI caches long shared prefixes at
  half price automatically.
- **SEO title and meta description** are checked by rules (`server/ai/seoChecks.js`): length,
  names the page, one clean line. They don't go to GPT. The writer gives 3 versions and the
  longest that passes is used.
- **Thinking.** Sonnet 5 thinks before writing, billed as output, and how long varies a lot from
  call to call. A draft that comes back empty or cut off is rewritten once, then the field is
  reported as failed. It is never saved blank or half-finished.

Measured on real pages (Oct 2026): about ₹5 of Claude per specialization page, down from ₹8-9.
GPT was out of credits during the check, so its saving is estimated (about ₹4, down from ₹7.5-8.7).
`input_tokens` in the logs is the uncached part only; `cache_read_tokens`/`cache_write_tokens`
hold the rest.

Each guard was checked by breaking the code on purpose (removing the budget check, the image
limiter, a timeout or the list cache, adding a stray poll, requesting 2 images per call, removing
the cache warm-up or a cache breakpoint, putting the field name in the cached prefix, sending SEO
fields to GPT, saving cut-off text) and confirming the right test failed.

## Limits (server environment variables)

All have safe defaults in `server/config.js` (`config.limits`). Set them on the Render
service to change them without a code change.

| Variable | Default | What it caps |
|---|---|---|
| `AI_DAILY_BUDGET_USD` | `15` | Total Claude and GPT spend per UTC day. `<= 0` disables the cap. Today's spend shows next to the total AI cost on the home screen. |
| `IMAGE_GENERATIONS_PER_HOUR` | `30` | Image generate and regenerate requests per user per hour, across all image routes |
| `API_REQUESTS_PER_5_MIN` | `600` | Any signed-in request per user (normal use is well under 100) |
| `LOGIN_FAILURES_PER_15_MIN` | `10` | Failed sign-ins per email before that account is paused |
| `DB_STATEMENT_TIMEOUT_MS` | `15000` | Longest any single database query may run |
| `DB_CONNECT_TIMEOUT_MS` | `10000` | How long to wait for a database connection |
| `IMAGE_PIPELINE_TIMEOUT_MS` | `60000` | Calls to the image service |
| `WORDPRESS_TIMEOUT_MS` | `30000` | Publish calls to WordPress |

These are in-memory, per-process limits, which suits a single Render instance. The image service's
own Claude calls (writing image prompts) are not in `generation_logs`, so the image-per-hour
limit covers them rather than the daily AI budget.

## Adding to the app

- **A new route that calls Claude or GPT** needs `requireAiBudget` and a `rateLimit(...)`. The
  static guards fail otherwise.
- **A new route that starts image generation** needs `imageGenerationLimiter`.
- **New polling** goes through `useActivePolling` (`src/utils/useActivePolling.js`), not
  `setInterval`. If it hits the database, add a budget test to `api.usage.test.js`.
- **A new outbound call** needs `signal: AbortSignal.timeout(...)`.
