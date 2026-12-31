// Learning how DegreeBaba writes, first part: when a blog goes to the Admin, what a person changed in the wording of
// Content Studio's own draft becomes examples of it (compare.js). The Admin sees them in Blogs > Style learning.
import { sectionHtmlFrom } from '../ai/blogSection.js';
import { draftedText } from '../blogDrafting/steps.js';
import { getFinishedSteps } from '../repositories/blogDraftingRepo.js';
import { listWrittenSections, replaceStyleEdits } from '../repositories/blogStyleRepo.js';
import { editsIn } from './compare.js';

// `blog`: as it was sent. `userId`: who sent it. A blog that a person wrote from the start has nothing to compare with. The blog
// has been handed over by then, so a problem here is only logged.
export async function collectStyleEdits(blog, userId) {
  try {
    const draft = draftedText(await getFinishedSteps(blog.id));
    if (!draft) return;
    const rewrites = (await listWrittenSections(blog.id)).map(sectionHtmlFrom);
    await replaceStyleEdits(blog.id, editsIn({ draft, rewrites, blog }), userId);
  } catch (e) {
    console.error(`[blogs] blog ${blog.id}, the style examples couldn't be collected:`, e);
  }
}
