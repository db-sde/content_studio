import { useEffect, useId, useRef, useState } from 'react';
import { ImagePlus, RefreshCw, Trash2, X, AlertCircle, Maximize2, ImageOff } from 'lucide-react';
import { FieldWrapper } from './FieldTypes';
import { uploadDraftImage } from '../services/draftsClient';

// IMAGE field (Hero Image, Certificate Image): the file goes to Cloudinary through the server
// (server/routes/draftImages.js) and the field holds its address; WordPress gets its own copy when the
// page is published. States: empty (a drop zone), uploading (a progress bar - the rest of the form stays
// usable, and the field only changes once the upload has finished), filled (thumbnail, file details,
// Replace / Remove), an inline error, and read-only (thumbnail only).

const DEFAULT_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'];
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} bytes`;
}

const extensionOf = (name) => (/\.[a-z0-9]+$/i.exec(name || '')?.[0] || '').toLowerCase();

// The last part of a Cloudinary address, for an image that came without its original name (one
// sent from the micro app).
function nameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || '') || 'image';
  } catch {
    return 'image';
  }
}

// Same checks as the server's, so the common mistakes are caught before anything is sent.
function checkFile(file, { extensions, maxBytes }) {
  const ext = extensionOf(file.name);
  if (!extensions.includes(ext)) return `"${file.name}" isn't an allowed image. Use ${extensions.join(', ')}.`;
  if (!file.size) return `"${file.name}" is empty (0 bytes) - choose the image again.`;
  if (file.size > maxBytes) return `"${file.name}" is ${formatBytes(file.size)} - the limit is ${formatBytes(maxBytes)}. Make it smaller and try again.`;
  return null;
}

// Full-size view, in the app's modal style. Escape or the close button closes it.
function ImageLightbox({ url, title, onClose }) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="bg-white rounded-2xl max-w-5xl w-full max-h-full p-4 shadow-2xl border border-border flex flex-col gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-navy uppercase tracking-wide truncate">{title}</h3>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-muted hover:text-navy hover:bg-off focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-off rounded-xl border border-border flex items-center justify-center">
          <img src={url} alt={title} className="max-w-full max-h-[75vh] object-contain" />
        </div>
      </div>
    </div>
  );
}

const buttonClass = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30 disabled:opacity-50 disabled:cursor-not-allowed';

export default function ImageField({
  field, value, draftId, disabled, lockReason, uploadInfo, meta, onUploaded, onRemove, onConfirm, aspect = 'video'
}) {
  const inputId = useId();
  const helpId = useId();
  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  const [progress, setProgress] = useState(null); // 0..1 while uploading, else null
  const [uploadingName, setUploadingName] = useState('');
  const [error, setError] = useState(null); // { message, retryFile? }
  const [viewing, setViewing] = useState(false);
  // Measured for one image address each, so a new image starts with nothing measured.
  const [measured, setMeasured] = useState({ url: null }); // { url, width, height, bytes, broken }

  const extensions = uploadInfo?.extensions || DEFAULT_EXTENSIONS;
  const maxBytes = uploadInfo?.maxBytes || DEFAULT_MAX_BYTES;
  const configured = uploadInfo ? uploadInfo.configured !== false : true;
  const url = typeof value === 'string' && /^https?:\/\//i.test(value.trim()) ? value.trim() : '';
  const uploading = progress !== null;

  // A closed draft mustn't receive the end of an upload started in it.
  useEffect(() => () => abortRef.current?.abort(), []);

  // The file size of an image that arrived without its details (one sent from the micro app): asked of
  // Cloudinary, which allows it from the browser. Not knowing it is fine.
  useEffect(() => {
    if (!url || meta?.bytes || !/^https:\/\/res\.cloudinary\.com\//.test(url)) return undefined;
    const controller = new AbortController();
    fetch(url, { method: 'HEAD', signal: controller.signal })
      .then(res => { const n = Number(res.headers.get('content-length')); if (n > 0) setMeasured(m => ({ ...(m.url === url ? m : { url }), bytes: n })); })
      .catch(() => {});
    return () => controller.abort();
  }, [url, meta?.bytes]);

  const start = async (file) => {
    if (!file || uploading) return;
    const problem = checkFile(file, { extensions, maxBytes });
    if (problem) { setError({ message: problem }); return; }
    setError(null);
    setUploadingName(file.name);
    setProgress(0);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await uploadDraftImage(draftId, field.key, file, { onProgress: setProgress, signal: controller.signal });
      onUploaded?.(result);
    } catch (e) {
      if (e.name === 'AbortError') return;
      // Worth trying again only when it wasn't the file itself that was refused.
      const fileProblem = [400, 403, 413, 415].includes(e.status);
      setError({ message: e.message || 'The upload failed.', retryFile: fileProblem ? null : file, notConfigured: e.code === 'cloudinary_not_configured' });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setProgress(null);
      setUploadingName('');
    }
  };

  const browse = () => { if (!disabled && configured && !uploading) inputRef.current?.click(); };
  const cancel = () => abortRef.current?.abort();

  const confirmRemove = () => {
    onConfirm?.({
      title: `Remove the ${field.label.toLowerCase()}?`,
      message: 'The image is taken off this draft. A page already on WordPress keeps its current image until the page is published again.',
      confirmLabel: 'Remove image',
      danger: true,
      onConfirm: () => { setError(null); onRemove?.(); }
    });
  };

  const seen = measured.url === url ? measured : {};
  const broken = !!seen.broken;
  const filename = meta?.filename || (url ? nameFromUrl(url) : '');
  const width = meta?.width || seen.width;
  const height = meta?.height || seen.height;
  const size = formatBytes(meta?.bytes || seen.bytes);
  const details = [size, width && height ? `${width} × ${height} px` : null].filter(Boolean).join(' · ');
  const aspectClass = aspect === 'certificate' ? 'aspect-[4/3]' : 'aspect-video';
  const allowedText = `${extensions.map(e => e.slice(1).toUpperCase()).filter((e, i, a) => a.indexOf(e) === i && e !== 'JPEG').join(', ')} · up to ${formatBytes(maxBytes)}`;

  const fileInput = (
    <input
      ref={inputRef}
      id={inputId}
      type="file"
      accept={extensions.join(',')}
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; start(f); }}
    />
  );

  const dropHandlers = disabled || !configured ? {} : {
    onDragOver: (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragOver(true); },
    onDragLeave: () => setDragOver(false),
    onDrop: (e) => { e.preventDefault(); setDragOver(false); start(e.dataTransfer.files?.[0]); }
  };

  const thumbnail = url && (
    <button
      type="button"
      onClick={() => !broken && setViewing(true)}
      aria-label={`View ${field.label.toLowerCase()} full size`}
      className={`group relative w-full sm:w-56 shrink-0 ${aspectClass} rounded-lg border border-border bg-off overflow-hidden flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30 ${broken ? 'cursor-default' : 'cursor-zoom-in'}`}
    >
      {broken ? (
        <span className="flex flex-col items-center gap-1 text-muted text-[11px] font-medium px-3 text-center">
          <ImageOff className="w-5 h-5" aria-hidden="true" />
          Couldn&apos;t load this image
        </span>
      ) : (
        <>
          <img
            src={url}
            alt={`${field.label}: ${filename}`}
            className="w-full h-full object-contain"
            onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; setMeasured(m => ({ ...(m.url === url ? m : { url }), width: w, height: h })); }}
            onError={() => setMeasured(m => ({ ...(m.url === url ? m : { url }), broken: true }))}
          />
          <span className="absolute right-1.5 bottom-1.5 p-1 rounded-md bg-white/90 border border-border text-navy opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" aria-hidden="true">
            <Maximize2 className="w-3.5 h-3.5" />
          </span>
        </>
      )}
    </button>
  );

  const errorLine = error && (
    <div role="alert" className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-1.5 text-xs font-medium text-danger">
      <span className="flex items-start gap-1.5 min-w-0">
        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
        <span className="break-words">{error.message}</span>
      </span>
      {error.retryFile && (
        <button type="button" onClick={() => start(error.retryFile)} className={`${buttonClass} border-danger/30 text-danger bg-white hover:bg-danger-soft py-1`}>
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Retry
        </button>
      )}
      <button type="button" onClick={() => setError(null)} aria-label="Dismiss" className="p-0.5 rounded text-danger/70 hover:text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  // Read-only: what's there, nothing to change it with.
  if (disabled) {
    return (
      <FieldWrapper label={field.label} labelSuffix={lockReason}>
        {url ? (
          <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
            {thumbnail}
            <div className="min-w-0 text-xs">
              <p className="font-semibold text-navy truncate" title={filename}>{filename}</p>
              {details && <p className="text-muted mt-0.5">{details}</p>}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 px-4 py-3 rounded-lg border border-border bg-off text-xs text-muted">
            <ImageOff className="w-4 h-4 shrink-0" aria-hidden="true" /> No image
          </div>
        )}
        {viewing && url && <ImageLightbox url={url} title={field.label} onClose={() => setViewing(false)} />}
      </FieldWrapper>
    );
  }

  return (
    <FieldWrapper label={field.label} labelSuffix={lockReason}>
      {fileInput}
      {field.hint && <p id={helpId} className="-mt-0.5 mb-2 text-xs text-muted">{field.hint}</p>}

      {!configured && (
        <div className="mb-2 flex items-start gap-2 px-3 py-2.5 rounded-lg border border-orange/30 bg-orange-soft text-xs text-navy" role="status">
          <AlertCircle className="w-4 h-4 shrink-0 text-orange mt-px" aria-hidden="true" />
          <span>{uploadInfo?.notConfiguredMessage || 'Image uploads are off: Cloudinary isn\'t set up on the server.'}</span>
        </div>
      )}

      {uploading ? (
        <div className="px-4 py-3 rounded-lg border border-border bg-white" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="font-semibold text-navy truncate">Uploading {uploadingName}</span>
            <span className="flex items-center gap-3 shrink-0">
              <span className="text-muted tabular-nums">{Math.round(progress * 100)}%</span>
              <button type="button" onClick={cancel} className="text-xs font-bold text-muted hover:text-navy rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30">Cancel</button>
            </span>
          </div>
          <div
            className="mt-2 h-1.5 rounded-full bg-off overflow-hidden"
            role="progressbar"
            aria-label={`Uploading ${field.label.toLowerCase()}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <div className="h-full bg-orange rounded-full transition-[width] duration-200" style={{ width: `${Math.max(3, Math.round(progress * 100))}%` }} />
          </div>
          {progress >= 1 && <p className="mt-1.5 text-[11px] text-muted">Saving to Cloudinary…</p>}
        </div>
      ) : url ? (
        <div {...dropHandlers} className={`flex flex-col sm:flex-row gap-3 sm:items-center rounded-lg ${dragOver ? 'ring-2 ring-orange/40 bg-orange-soft/40' : ''}`}>
          {thumbnail}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-navy truncate" title={filename}>{filename}</p>
            <p className="text-xs text-muted mt-0.5">{details || 'Image'}</p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button type="button" onClick={browse} disabled={!configured} className={`${buttonClass} border-border text-navy bg-white hover:bg-off`}>
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Replace
              </button>
              <button type="button" onClick={confirmRemove} className={`${buttonClass} border-border text-danger bg-white hover:bg-danger-soft`}>
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Remove
              </button>
            </div>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={browse}
          disabled={!configured}
          aria-describedby={field.hint ? helpId : undefined}
          aria-label={`Upload ${field.label.toLowerCase()}: drop an image here or browse. ${allowedText}`}
          {...dropHandlers}
          className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-lg border border-dashed text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/30 disabled:cursor-not-allowed disabled:bg-off ${
            dragOver ? 'border-orange bg-orange-soft' : error ? 'border-danger/50 bg-white hover:bg-off' : 'border-border-strong bg-white hover:bg-off hover:border-navy/40'
          }`}
        >
          <span className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${dragOver ? 'bg-orange text-white' : 'bg-navy-soft text-navy'}`}>
            <ImagePlus className="w-4 h-4" aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-navy">
              {dragOver ? 'Drop to upload' : <>Drop an image here or <span className="text-orange underline underline-offset-2">browse</span></>}
            </span>
            <span className="block text-xs text-muted mt-0.5">{allowedText}</span>
          </span>
        </button>
      )}

      {errorLine}
      {viewing && url && <ImageLightbox url={url} title={field.label} onClose={() => setViewing(false)} />}
    </FieldWrapper>
  );
}
