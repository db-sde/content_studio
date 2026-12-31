import { useEffect, useRef, useState } from 'react';
import { moveBlog, pullDriveVersion, saveBlog } from '../services/blogsClient';
import { useToast } from '../context/ToastContext';
import { createSaver } from './saver';

const keysOf = ({ text_key, wording_key, body_key }) => ({ text: text_key, wording: wording_key, body: body_key });

// An open blog's saver (saver.js), how saving is going, when it was last saved here, the keys of the text as it's stored,
// `move` to hand the blog on, `pull` to put the Google Doc's version in its place and `check` to start a check of it.
// Leaving the page saves what's left; closing the tab before that makes the browser ask first.
export function useBlogSaver(blog, fields) {
  const [state, setState] = useState({ status: 'saved' });
  const [savedAt, setSavedAt] = useState(null);
  const [keys, setKeys] = useState(() => keysOf(blog));
  const [saver] = useState(() => createSaver({
    version: blog.version, fields, onState: setState,
    send: async (version, changes) => {
      const saved = await saveBlog(blog.id, { version, changes });
      setSavedAt(saved.updated_at);
      setKeys(keysOf(saved));
      return saved;
    }
  }));
  const toast = useToast();
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; });

  useEffect(() => {
    const beforeUnload = (e) => { if (saver.isUnsaved()) e.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      // After a conflict the page has said so already.
      if (!saver.inConflict()) saver.save().catch(e => toastRef.current.error(`Your last changes to the blog weren't saved. ${e.message}`, 15000));
    };
  }, [saver]);

  // Saves what's left, then does something with the blog as it's stored. Answers with the blog as it is now.
  const afterSaving = async (act) => {
    await saver.save();
    try {
      return await act(saver.version());
    } catch (e) {
      saver.stopOnConflict(e);
      throw e;
    }
  };
  const move = (action, message) => afterSaving(version => moveBlog(blog.id, { action, version, message }));
  const pull = (key) => afterSaving(version => pullDriveVersion(blog.id, { version, key }));
  const check = (start) => afterSaving(version => start(blog.id, { version }));
  return { saver, state, savedAt, keys, move, pull, check };
}
