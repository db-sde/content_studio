import { getActiveStyleVersion, withoutBlogs } from '../repositories/styleVersionsRepo.js';

let cached = null;

// Loads the single active editorial_style_versions row, cached for the process lifetime since it
// rarely changes. Explicitly invalidated by clearStyleCache() whenever the Style Evolution
// workflow activates a new version, so a newly-activated style takes effect immediately rather
// than requiring a server restart. `style_json` is what every text follows, `blogRules` what only blogs follow as well.
export async function getActiveStyle() {
  if (cached) return cached;

  const row = await getActiveStyleVersion();
  if (!row) {
    throw new Error('No active editorial_style_versions row found — this should have been seeded on boot.');
  }

  const style = JSON.parse(row.style_json);
  cached = { version: row.version, style_json: withoutBlogs(style), blogRules: style.blogs?.rules || [] };
  return cached;
}

export function clearStyleCache() {
  cached = null;
}
