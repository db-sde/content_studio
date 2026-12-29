// The app's own time format, the same as iso_now() in the database (001_init.sql).
export const isoAfter = (ms) => new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
