// Which pages are live on WordPress, and where: internal links may only go to those. WordPress itself says so,
// since most live pages weren't published from Content Studio; it's only read here. A live page is matched to its
// document by what it's about: its university and program, or for blogs and category pages what its title says.
import { config } from '../config.js';
import { listLiveTitles } from '../integrations/wordpressClient.js';
import { pageTitle } from '../integrations/wordpressAcf.js';
import { listFinishedDrafts, listPageLabels, saveLivePages } from '../repositories/kbRepo.js';
import { listUniversities, listAllPrograms } from '../repositories/universitiesRepo.js';
import { universityIdOf } from '../../src/config/universities.js';
import { KnowledgeBaseError } from './errors.js';
import { KB_PAGE_TYPES, labelPage, pageKey } from './tagging.js';

const wordpressConfigured = () => ['siteUrl', 'appUser', 'appPassword'].every(key => config.wordpress[key]);

async function listLiveOnWordPress() {
  const live = [];
  for (const pageType of KB_PAGE_TYPES) {
    try {
      for (const page of await listLiveTitles(pageType)) live.push({ pageType, title: page.title, url: page.link });
    } catch (e) {
      console.warn(`[kb] couldn't list the live ${pageType} pages:`, e.message);
      throw new KnowledgeBaseError('WordPress didn\'t say which pages are live. It\'s asked again at the next sync.', 'wordpress');
    }
  }
  return live;
}

// The pages published from Content Studio. A blog's document is called what the uploaded file was, more often
// than what the page is.
const fromDrafts = (drafts) => drafts.filter(d => d.wordpress_url).flatMap(d => {
  const page = { pageType: d.page_type, universityId: universityIdOf(d), url: d.wordpress_url };
  const fileName = ['blog', 'category'].includes(d.page_type) && String(d.source_filename || '').replace(/\.docx?$/i, '');
  return [{ ...page, title: pageTitle(d.page_type, d) }, ...(fileName ? [{ ...page, title: fileName }] : [])];
});

// Saves every page's address, and takes it off pages that aren't live any more. With a `draftId`, only that
// draft's page is looked at: it was published just now.
export async function updateLivePages(draftId = null) {
  const askWordPress = draftId === null && wordpressConfigured();
  const [drafts, onWordPress, pages, universities, programs] = await Promise.all([
    listFinishedDrafts(KB_PAGE_TYPES, draftId), askWordPress ? listLiveOnWordPress() : [], listPageLabels(), listUniversities(), listAllPrograms()
  ]);
  const stillLive = new Set(onWordPress.map(p => p.url));
  const published = fromDrafts(drafts).filter(p => !askWordPress || stillLive.has(p.url));

  const urls = new Map();
  for (const page of [...onWordPress, ...published]) {
    const key = pageKey(labelPage(page, { universities, programs }));
    if (key) urls.set(key, page.url);
  }
  // The automated blogs know their own address (blogPages.js).
  const live = pages.filter(p => p.source !== 'blog').map(p => ({ id: p.id, url: urls.get(pageKey(p)) || null }));
  // Without WordPress's own list, a page that isn't in it proves nothing.
  await saveLivePages(askWordPress ? live : live.filter(p => p.url));
}
