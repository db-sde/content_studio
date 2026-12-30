// Saves a blog while someone works on it: a moment after they stop typing, one save at a time, and only what
// changed. `send(version, changes)` stores the changes and answers with the new version. `onState` hears how it's
// going: { status: 'saved' | 'unsaved' | 'saving' | 'error' | 'conflict', message }.
// After a conflict (someone else changed the blog) nothing more is sent: the page has to be opened again.
export function createSaver({ version, fields, send, onState, delayMs = 1500 }) {
  let stored = { ...fields };
  let current = { ...fields };
  let timer = null;
  let running = null;
  let conflict = null;

  const changes = () => Object.fromEntries(Object.entries(current).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(stored[key])));
  const isUnsaved = () => Object.keys(changes()).length > 0;

  function failed(e) {
    if (e.code === 'changed_elsewhere') conflict = e;
    onState({ status: conflict ? 'conflict' : 'error', message: e.message });
  }

  async function sendChanges() {
    const sent = changes();
    onState({ status: 'saving' });
    try {
      ({ version } = await send(version, sent));
      stored = { ...stored, ...sent };
      onState({ status: isUnsaved() ? 'unsaved' : 'saved' });
    } catch (e) {
      failed(e);
      throw e;
    } finally {
      running = null;
    }
  }

  // Resolves once everything typed so far is stored.
  async function save() {
    clearTimeout(timer);
    while (running) await running;
    if (conflict) throw conflict;
    if (!isUnsaved()) return;
    running = sendChanges();
    await running;
  }

  return {
    save,
    isUnsaved,
    inConflict: () => !!conflict,
    version: () => version,
    // For what else is done with the blog as it was saved here: a conflict there is one here.
    stopOnConflict(e) { if (e.code === 'changed_elsewhere') failed(e); },
    // How the page itself writes something that's already stored: not a change.
    startFrom(patch) {
      stored = { ...stored, ...patch };
      current = { ...current, ...patch };
    },
    change(patch) {
      current = { ...current, ...patch };
      clearTimeout(timer);
      if (conflict) return;
      if (!isUnsaved()) {
        if (!running) onState({ status: 'saved' });
        return;
      }
      if (!running) onState({ status: 'unsaved' });
      timer = setTimeout(() => { save().catch(() => {}); }, delayMs);
    }
  };
}
