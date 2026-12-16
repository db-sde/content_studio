// Hero / Certificate image uploads on a draft (IMAGE fields, see src/config/schemas.js). The file goes
// to Cloudinary and the field stores its HTTPS address; WordPress gets its own copy only when the page
// is published (attachImage in integrations/wordpressClient.js). Registered on the drafts router.
import multer from 'multer';
import { asyncRoute } from '../middleware/errorHandler.js';
import { config } from '../config.js';
import { getDraftById, updateDraftFormData } from '../repositories/draftsRepo.js';
import { getEffectiveSchemas } from '../repositories/fieldSettingsRepo.js';
import { recordUploadedImage, listDraftImages } from '../repositories/draftImagesRepo.js';
import { canEditFieldServer } from '../utils/serverPermissions.js';
import { findSchemaField } from '../../src/config/fieldSettings.js';
import { checkImageUpload, formatBytes, IMAGE_EXTENSIONS, slugify } from '../utils/imageFiles.js';
import { uploadImageToCloudinary, isCloudinaryConfigured, CLOUDINARY_NOT_CONFIGURED } from '../integrations/cloudinaryClient.js';

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

// One file, in memory: it only has to last until it's passed on to Cloudinary.
function receiveOneFile(req, res) {
  const maxBytes = config.limits.imageUploadMaxBytes;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxBytes, files: 1, fields: 5 } }).single('file');
  return new Promise((resolve, reject) => {
    upload(req, res, (err) => {
      if (!err) return resolve(req.file || null);
      if (err.code === 'LIMIT_FILE_SIZE') return reject(fail(413, `That image is larger than ${formatBytes(maxBytes)}. Make it smaller and try again.`, 'too_large'));
      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') return reject(fail(400, 'Send one image, in the "file" field.', 'bad_request'));
      reject(fail(400, `The upload couldn't be read (${err.message}). Try again.`, 'bad_request'));
    });
  });
}

export function registerDraftImageRoutes(router, { loadDraftOr404, isDraftOwnerOrNotIntern, claimFromBucket = async (user, draft) => draft }) {
  // What the editor shows for the draft's images: whether uploads are possible at all, the limits,
  // and what's known about each uploaded file (name, size, pixel size).
  router.get('/:id/images', asyncRoute(async (req, res) => {
    const draft = await loadDraftOr404(req.params.id);
    res.json({
      configured: isCloudinaryConfigured(),
      notConfiguredMessage: isCloudinaryConfigured() ? null : CLOUDINARY_NOT_CONFIGURED,
      maxBytes: config.limits.imageUploadMaxBytes,
      extensions: IMAGE_EXTENSIONS,
      images: await listDraftImages(draft.id)
    });
  }));

  // Upload one image into one IMAGE field. Who may do it is the field's own rule (canEditFieldServer),
  // checked before the file is even read. The field is set on the draft here, so an upload is never
  // lost to a tab closed before the next autosave.
  router.post('/:id/images/:fieldKey', asyncRoute(async (req, res) => {
    const draft = await loadDraftOr404(req.params.id);
    const fieldKey = String(req.params.fieldKey || '');
    const schema = (await getEffectiveSchemas())[draft.page_type];
    const field = findSchemaField(schema, fieldKey);
    if (!field || field.type !== 'IMAGE') throw fail(400, `${draft.page_type} pages have no image field "${fieldKey}".`, 'bad_field');

    const permissionCtx = {
      role: req.currentUser.role,
      draftStatus: draft.status,
      allowInternAiEdit: !!draft.allow_intern_ai_edit,
      isDraftOwner: isDraftOwnerOrNotIntern(req.currentUser, draft),
      fromDocument: draft.source === 'parser'
    };
    if (!canEditFieldServer(draft.page_type, fieldKey, permissionCtx, schema)) {
      throw fail(403, draft.status === 'approved'
        ? 'This draft is approved, so its images can\'t change. Reopen it first.'
        : `You can't change "${field.label}" on this draft right now.`, 'locked');
    }
    if (!isCloudinaryConfigured()) throw fail(503, CLOUDINARY_NOT_CONFIGURED, 'cloudinary_not_configured');
    // An intern's upload to a micro app page in the interns' bucket takes the page (see routes/drafts.js).
    await claimFromBucket(req.currentUser, draft);

    const file = await receiveOneFile(req, res);
    if (!file) throw fail(400, 'No image was sent. Choose a file and try again.', 'bad_request');
    const filename = String(file.originalname || '').replace(/[\r\n"\\]/g, '_').slice(0, 200);
    const checked = checkImageUpload({ filename, buffer: file.buffer, maxBytes: config.limits.imageUploadMaxBytes });
    if (!checked.ok) throw fail(checked.status, checked.error, 'bad_image');

    const uploaded = await uploadImageToCloudinary(file.buffer, { name: `${draft.id}-${slugify(fieldKey)}` });
    const image = {
      url: uploaded.url,
      fieldKey,
      filename,
      bytes: uploaded.bytes ?? file.buffer.length,
      width: uploaded.width,
      height: uploaded.height,
      mime: checked.image.mime
    };
    await recordUploadedImage({ draftId: draft.id, ...image, userId: req.currentUser.id });

    // Read again just before writing: the draft may have been autosaved while the file was uploading.
    const latest = await getDraftById(draft.id);
    const updated = await updateDraftFormData(draft.id, { ...latest.form_data, [fieldKey]: uploaded.url }, req.currentUser.id);
    res.status(201).json({ url: uploaded.url, image, draft: updated });
  }));
}
