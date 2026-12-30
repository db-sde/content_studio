import { useState, useEffect, useReducer, useRef, useCallback, useMemo } from 'react';
import {
  schemas,
  PAGE_TYPES,
  SCHEMA_DETAILS,
  getInitialState,
  transformToACF,
  validateState,
  validateFactsOnly,
  calculateProgress,
  getSectionStatus,
  getIcon,
  isHeadingFieldKey,
  toTitleCase,
  normalizeHeadingFields,
  normalizeLoadedFormData,
  bulletListHtmlToText
} from './config/schemas';
import {
  TextInput,
  TextArea,
  RichText,
  RepeaterBuilder,
  SearchableSelect,
  UniversityPicker
} from './components/FieldTypes';
import { AiFieldToolbar } from './components/AiFieldToolbar';
import { AssignInternMenu } from './components/AssignInternMenu';
import { InvitePanel } from './components/InvitePanel';
import { ChatbotPanel } from './components/ChatbotPanel';
import { PublishingUpdatesPanel } from './components/PublishingUpdatesPanel';
import { BulkActionsBar } from './components/BulkActionsBar';
import { BulkProgress } from './components/BulkProgress';
import { runBulkInChunks } from './utils/bulkInChunks';
import { FieldTags } from './components/FieldTags';
import ImageField from './components/ImageField';
import { FieldSettingsPanel } from './screens/FieldSettingsPanel';
import { buildEffectiveSchemas, withCustomFields, aiFieldsOf, aiFactsOf, aiOutputFormatOf, fieldsOutOfInternReach, findSchemaField } from './config/fieldSettings';
import * as fieldSettingsClient from './services/fieldSettingsClient';
import { RemarksPanel } from './components/RemarksPanel';
import { ColumnFilter } from './components/ColumnFilter';
import { ALL, buildDraftColumns, matchesOtherColumns, columnOptionsWithChoice } from './utils/draftColumnFilters';
import { NotificationsPanel } from './components/NotificationsPanel';
import { ImageGenerationPanel } from './components/ImageGenerationPanel';
import { StandaloneImageGeneratorPanel } from './components/StandaloneImageGeneratorPanel';
import { StyleReviewPanel } from './screens/StyleReviewPanel';
import { ActivityPanel } from './screens/ActivityPanel';
import { syncFieldRecord, getPricingEstimate, getGlobalCostSummary } from './services/aiClient';
import { listDirectoryEntries } from './services/directoryClient';
import { listUniversities } from './services/universitiesClient';
import { UNIVERSITY_ID_KEY, UNIVERSITY_NAME_KEY, hasUniversity, universityIdOf, isUniversityUnmatched, findUniversity, universityFieldsFor } from './config/universities';
import { UniversitiesPanel } from './screens/UniversitiesPanel';
import { BlogsHome } from './blogs/BlogsHome';
import { NOTIFICATION_TYPE_VERBS } from './utils/notificationFormat';
import { useActivePolling, POLL_INTERVAL_MS, LIST_POLL_INTERVAL_MS, SLOW_POLL_INTERVAL_MS } from './utils/useActivePolling';
import * as draftsClient from './services/draftsClient';
import * as notificationsClient from './services/notificationsClient';
import { canEditField, getLockReason, isInInternBucket } from './utils/permissions';
import { normalizeKey, parseBulkPasteLines, extractRepeaterBlocks, fieldNamesOf } from './utils/pasteParsing';
import { useAuth } from './context/AuthContext';
import { useToast } from './context/ToastContext';
import { BootstrapScreen } from './screens/BootstrapScreen';
import { LoginScreen } from './screens/LoginScreen';
import { onServerWaking } from './services/httpClient';
import { InviteAcceptScreen } from './screens/InviteAcceptScreen';
import { PasswordResetScreen } from './screens/PasswordResetScreen';
import {
  ArrowLeft, Save, Download, Eye, Copy, Trash2,
  History, Sparkles, CheckCircle, AlertCircle, X, ChevronRight,
  Check, CornerDownRight, ClipboardPaste, GraduationCap, BookOpen, Award, Pencil, Bell,
  Flame, ShieldCheck, Globe, ExternalLink, ChevronDown, LayoutGrid, FolderOpen, Images, Search, Lock, RotateCw, FileText, Newspaper, ListChecks
} from 'lucide-react';
import { SummaryUploadPanel } from './components/SummaryUploadPanel';
import { SummaryField, SeoField, SerpPreview, ReadingTimeField } from './components/SummaryFields';
import { isSummaryPageType, SUMMARY_AI_FIELDS } from './config/summaryPages';
import PhoneApp from './phone/PhoneApp';
import { isPhoneScreen } from './phone/phoneLogic';
import './App.css';

// Per-page-type icon + blurb for the home screen template cards. Purely cosmetic — deliberately
// kept out of schemas.js, which stays the single source of truth for form/data structure.
const PAGE_TYPE_META = {
  university: { icon: GraduationCap, description: 'Full institution profile — accreditations, rankings, programs, and faculty.' },
  course: { icon: BookOpen, description: 'A single degree program — fees, eligibility, syllabus, and placements.' },
  specialization: { icon: Award, description: 'A specialization track within a course, with its own fees and syllabus.' }
};

// Single source of truth for the 4-stage draft workflow's display label, used everywhere a draft's
// status is shown (the workspace header pill, the home screen's drafts table) — previously each
// call site re-derived the same label/colors via its own ternary chain, which could silently drift
// out of sync if a future edit only updated one of them.
const DRAFT_STATUS_LABELS = {
  intern_editing: 'Intern Editing',
  senior_review: 'Senior Review',
  admin_review: 'Admin Review',
  approved: 'Approved'
};

// Dark-header variant (workspace toolbar) — semi-transparent badge + a matching solid dot.
const DRAFT_STATUS_HEADER_STYLES = {
  intern_editing: { badge: 'bg-white/10 text-gray-300', dot: 'bg-gray-300' },
  senior_review: { badge: 'bg-info/15 text-info', dot: 'bg-info' },
  admin_review: { badge: 'bg-purple-review/15 text-purple-review', dot: 'bg-purple-review' },
  approved: { badge: 'bg-green-success/15 text-green-success', dot: 'bg-green-success' }
};

// Light-background variant (drafts table on the home screen) — solid-soft badge, no dot.
const DRAFT_STATUS_TABLE_STYLES = {
  intern_editing: 'bg-off text-muted',
  senior_review: 'bg-info-soft text-info',
  admin_review: 'bg-purple-review-soft text-purple-review',
  approved: 'bg-green-soft text-green-success'
};

// Every status a draft can be in — the Admin's status chip lists all of these (minus whichever
// one the draft is already in) as direct jump targets via the 'admin-set-status' override, not
// just whatever the normal Intern -> Senior -> Admin chain would allow next.
const ALL_DRAFT_STATUSES = ['intern_editing', 'senior_review', 'admin_review', 'approved'];

// Saved Drafts filter chips: the four statuses plus two cross-cutting buckets. "Sent Back" is any
// draft that was bounced backwards (prioritized_at set - cleared again when its recipient sends it
// forward), so a Senior's reverted page shows up in its own bucket instead of lingering in theirs.
// "Duplicates" is any draft sharing its page type + university + title with another one.
// The Intern who currently owns a draft - the one a Senior/Admin assigned it to, else its creator.
// Falls back to the creator fields so the UI still works against a backend that hasn't yet been
// redeployed with assignment support (no owner_* in the list response).
const ownerIdOf = (draft) => draft.owner_user_id ?? draft.created_by_user_id;
// A micro app page no intern has taken yet sits in the interns' bucket - its "owner" is the Document
// Parser account, which nobody is, so it's shown as the bucket instead.
const INTERN_BUCKET_LABEL = "Interns' bucket";
const ownerNameOf = (draft) => (draft.source === 'parser' && !draft.assigned_to_user_id)
  ? INTERN_BUCKET_LABEL
  : (draft.owner_name ?? draft.created_by_name);
// May this intern edit this draft? Theirs, or a micro app page in the interns' bucket (any intern's
// until one of them saves a change to it, which makes it theirs - see isInInternBucket).
const internMayEdit = (draft, userId) => ownerIdOf(draft) === userId || isInInternBucket(draft);
// The micro app credits its own Document Parser account as a page's submitter until an intern sends it
// on - not a person, so there's no "Submitted by" to show yet.
const sentInByMicroApp = (draft) => draft.source === 'parser' && draft.submitted_by_user_id === draft.created_by_user_id;

const DRAFT_FILTER_KEYS = ['all', ...ALL_DRAFT_STATUSES, 'sent_back', 'duplicates'];

// Saved Drafts table columns that get a filter dropdown in their header (utils/draftColumnFilters.js).
const DRAFT_TABLE_COLUMNS = [
  { id: 'university', label: 'University Name', allLabel: 'All universities' },
  { id: 'pageType', label: 'Page Type', allLabel: 'All types' },
  { id: 'program', label: 'Page/Spec Title', allLabel: 'All programs' },
  { id: 'intern', label: 'Intern', allLabel: 'All interns' },
  { id: 'duplicate', label: 'Duplicate Check', allLabel: 'All' },
  { id: 'status', label: 'Status', allLabel: 'All stages' },
  { id: 'edited', label: 'Last Edited', allLabel: 'Any time' }
];
const EMPTY_COLUMN_FILTERS = Object.fromEntries(DRAFT_TABLE_COLUMNS.filter(c => c.id !== 'status').map(c => [c.id, 'all']));
// What the Status column's dropdown can hold; the status buttons' "Duplicates" isn't one of them.
const STATUS_COLUMN_KEYS = [...ALL_DRAFT_STATUSES, 'sent_back'];

const DRAFT_FILTER_LABELS = { all: 'All', ...DRAFT_STATUS_LABELS, sent_back: 'Sent Back', duplicates: 'Duplicates' };

// Groups a section's fields into alternating "grid" runs (consecutive short single-line fields,
// packed 2-3 per row) and "single" full-width fields (textarea/rich text/repeater) — pure
// presentation, doesn't touch the schema or field order.
const groupFieldsForLayout = (fields) => {
  const groups = [];
  let run = [];
  fields.forEach(field => {
    if (field.type === 'TEXT_INPUT' || field.type === 'UNIVERSITY') {
      run.push(field);
    } else {
      if (run.length) { groups.push({ type: 'grid', fields: run }); run = []; }
      groups.push({ type: 'single', fields: [field] });
    }
  });
  if (run.length) groups.push({ type: 'grid', fields: run });
  return groups;
};

// Resolves the option list for a SEARCHABLE_SELECT field. University options are plain strings;
// course options carry their own university name (see the directory-fetch effect below) so a
// field declaring `scopedByFieldKey` (the specialization schema's Linked Course, scoped to its
// own Linked University) narrows to just that university's courses — falling back to the full
// unfiltered list whenever nothing's selected yet or nothing matches, so the dropdown never goes
// silently empty just because the sibling field hasn't been picked (or was typed as "Other").
const getSearchableSelectOptions = (field, formData, directoryOptions) => {
  const entries = directoryOptions[field.directoryPageType] || [];
  if (!field.scopedByFieldKey) return entries;

  const scopeValue = formData[field.scopedByFieldKey];
  const scoped = scopeValue ? entries.filter(e => e.universityName === scopeValue) : [];
  return (scoped.length ? scoped : entries).map(e => e.value);
};

// Action Types for Reducer
const ACTIONS = {
  START_FORM: 'START_FORM',
  UPDATE_FIELD: 'UPDATE_FIELD',
  LOAD_DRAFT: 'LOAD_DRAFT',
  RESET: 'RESET',
  SYNC_DRAFT_ID: 'SYNC_DRAFT_ID',
  MERGE_FIELDS: 'MERGE_FIELDS',
  SET_DRAFT_STATUS: 'SET_DRAFT_STATUS',
  SET_ALLOW_INTERN_AI_EDIT: 'SET_ALLOW_INTERN_AI_EDIT',
  BULK_UPDATE_FIELDS: 'BULK_UPDATE_FIELDS',
  SET_WORDPRESS_URL: 'SET_WORDPRESS_URL'
};

// State Reducer
function formReducer(state, action) {
  switch (action.type) {
    case ACTIONS.START_FORM:
      return {
        activePageType: action.payload.pageType,
        activeDraftId: action.payload.draftId,
        formData: action.payload.initialState,
        status: 'intern_editing',
        allowInternAiEdit: false,
        prioritizedAt: null,
        wordpressUrl: null
      };
    case ACTIONS.UPDATE_FIELD:
      return {
        ...state,
        formData: {
          ...state.formData,
          // Section headings are always stored title-cased ("About The Program") - see
          // toTitleCase in schemas.js. Length-preserving, so the caret never jumps while typing.
          [action.payload.key]: isHeadingFieldKey(action.payload.key) && typeof action.payload.value === 'string'
            ? toTitleCase(action.payload.value)
            : action.payload.value
        }
      };
    case ACTIONS.LOAD_DRAFT:
      return {
        activePageType: action.payload.pageType,
        activeDraftId: action.payload.draftId,
        formData: normalizeLoadedFormData(action.payload.state, action.payload.pageType),
        status: action.payload.status,
        allowInternAiEdit: action.payload.allowInternAiEdit,
        prioritizedAt: action.payload.prioritizedAt ?? null,
        wordpressUrl: action.payload.wordpressUrl ?? null
      };
    case ACTIONS.SYNC_DRAFT_ID:
      return {
        ...state,
        activeDraftId: action.payload.draftId
      };
    case ACTIONS.MERGE_FIELDS:
      return {
        ...state,
        formData: { ...state.formData, ...action.payload.formData },
        status: action.payload.status
      };
    case ACTIONS.SET_DRAFT_STATUS:
      return {
        ...state,
        status: action.payload.status,
        prioritizedAt: action.payload.prioritizedAt !== undefined ? action.payload.prioritizedAt : state.prioritizedAt
      };
    case ACTIONS.SET_ALLOW_INTERN_AI_EDIT:
      return {
        ...state,
        allowInternAiEdit: action.payload.allow
      };
    case ACTIONS.BULK_UPDATE_FIELDS:
      return {
        ...state,
        formData: normalizeHeadingFields({ ...state.formData, ...action.payload.fields })
      };
    case ACTIONS.SET_WORDPRESS_URL:
      return {
        ...state,
        wordpressUrl: action.payload.wordpressUrl
      };
    case ACTIONS.RESET:
      return {
        activePageType: null,
        activeDraftId: null,
        formData: {},
        status: null,
        allowInternAiEdit: false,
        prioritizedAt: null,
        wordpressUrl: null
      };
    default:
      return state;
  }
}

function ContentStudioApp() {
  const { currentUser, logout } = useAuth();
  const toast = useToast();
  const [state, dispatch] = useReducer(formReducer, {
    activePageType: null,
    activeDraftId: null,
    formData: {},
    status: null,
    allowInternAiEdit: false,
    prioritizedAt: null,
    wordpressUrl: null
  });

  const { activePageType, activeDraftId, formData, status: draftStatus, allowInternAiEdit, prioritizedAt, wordpressUrl } = state;
  const isPrioritized = !!prioritizedAt;

  // Local UI States
  const [showInvitePanel, setShowInvitePanel] = useState(false);
  const [showChatbotPanel, setShowChatbotPanel] = useState(false);
  const [showPublishingUpdates, setShowPublishingUpdates] = useState(false);
  // Blog / Category Summary: the upload panel, and which field is being rewritten right now.
  const [showSummaryUpload, setShowSummaryUpload] = useState(false);
  const [regeneratingField, setRegeneratingField] = useState(null);
  const [showStyleReview, setShowStyleReview] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [showFieldSettings, setShowFieldSettings] = useState(false);
  const [showUniversities, setShowUniversities] = useState(false);
  // The Admin's Field Settings (shown / mandatory / AI-generated / who fills each field) and where
  // each field goes on WordPress. Every form, check and AI call reads effectiveSchemas - the
  // built-in schemas with those settings applied (see config/fieldSettings.js); the server applies
  // the same settings to everything it checks.
  // fieldSettings: { overrides, customFields } (customFields: the fields an Admin added).
  const [fieldSettings, setFieldSettings] = useState({ overrides: [], customFields: [] });
  const [wordpressTargets, setWordpressTargets] = useState(null);
  const effectiveSchemas = useMemo(() => buildEffectiveSchemas(fieldSettings.overrides, fieldSettings.customFields), [fieldSettings]);
  // Built-in + added fields, nothing hidden: what Preview/Download JSON shows (and publishing sends).
  const publishSchemas = useMemo(() => withCustomFields(fieldSettings.customFields), [fieldSettings]);
  const refreshFieldSettings = useCallback(() => {
    fieldSettingsClient.getFieldSettings().then(setFieldSettings).catch(e => console.error('Error loading field settings', e));
  }, []);
  const refreshWordpressTargets = useCallback(() => {
    fieldSettingsClient.getWordPressTargets().then(setWordpressTargets).catch(e => console.error('Error loading WordPress field list', e));
  }, []);
  useEffect(() => {
    refreshFieldSettings();
    refreshWordpressTargets();
  }, [refreshFieldSettings, refreshWordpressTargets]);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showJsonImageGenerator, setShowJsonImageGenerator] = useState(false);
  const [showDraftImageGenerator, setShowDraftImageGenerator] = useState(false);
  // Home is now two tabs instead of one cluttered scroll: 'create' (hero + templates) and
  // 'drafts' (the saved-drafts table, with all its status/priority/live badges) — splitting them
  // is what actually fixes the "too much on one page" complaint, not just re-styling the same pile.
  const [homeTab, setHomeTabState] = useState('create');
  // A bulk selection belongs to the tab it was made in, so bulk actions never reach drafts that
  // aren't on screen (Drafts vs From Micro App).
  const setHomeTab = (tab) => { setHomeTabState(tab); setSelectedDraftIds(new Set()); };
  // The automated blog open in the Blogs tab, if any.
  const [openBlogId, setOpenBlogId] = useState(null);
  // Fixed at a size that comfortably clears the compact bell+avatar cluster in the top-right
  // corner — that cluster no longer grows with the signed-in user's name/role (it's just an
  // avatar + chevron now), so this no longer needs to be measured live like the old wide pill did.
  const userBadgeClearance = 120;
  const [drafts, setDrafts] = useState([]);
  // A draft belongs to one Intern at a time - whoever a Senior/Admin assigned it to, or its creator
  // if it was never assigned. An Intern can open another Intern's draft to
  // read it but not change it (the server enforces this too - see isDraftOwnerOrNotIntern in
  // server/routes/drafts.js). Seniors/Admins are never restricted. Resolved from the polled drafts
  // list (which carries created_by_user_id) rather than adding owner info to the reducer; if the
  // list hasn't caught up with a just-created draft yet, treat it as the creator's own.
  const activeDraftMeta = activeDraftId ? drafts.find(d => d.id === activeDraftId) : null;
  // Drafts the document parser (micro app) sent in live in their own home tab, "From Micro App";
  // the Drafts tab lists the ones made here. Each draft shows in one tab only.
  const parserDrafts = useMemo(() => drafts.filter(d => d.source === 'parser'), [drafts]);
  const ownDrafts = useMemo(() => drafts.filter(d => d.source !== 'parser'), [drafts]);
  // Micro app pages in the interns' bucket, waiting for an intern to pick them up.
  const parserWaitingCount = parserDrafts.filter(d => isInInternBucket(d)).length;
  // A micro app page in the interns' bucket is every intern's until one of them takes it.
  // (Spelled out rather than calling isInInternBucket: the React Compiler lint rejects the component
  // when this line calls a function on activeDraftMeta. Same rule as isInInternBucket.)
  const isDraftOwner = currentUser.role !== 'intern' || !activeDraftMeta || ownerIdOf(activeDraftMeta) === currentUser.id
    || (activeDraftMeta.source === 'parser' && activeDraftMeta.status === 'intern_editing' && !activeDraftMeta.assigned_to_user_id);
  // A draft from the micro app: its text fields hold the Word document's text, which the Intern
  // working on it corrects - so they're editable for that Intern, where a draft made here keeps its
  // AI-written fields locked (see canEditField). Otherwise both kinds of draft work the same.
  const fromDocument = activeDraftMeta?.source === 'parser';
  const [draftsSearch, setDraftsSearch] = useState('');
  const [expandedSections, setExpandedSections] = useState({});
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [isExportingFullData, setIsExportingFullData] = useState(false);
  const [pricingEstimate, setPricingEstimate] = useState(null);
  const [costSummary, setCostSummary] = useState(null);
  // Option lists for SEARCHABLE_SELECT fields, keyed by directoryPageType ('university'/'course').
  const [directoryOptions, setDirectoryOptions] = useState({});
  // The shared university list (config/universities.js), read again whenever a page is opened so one
  // an Admin has just added is there to pick.
  const [universities, setUniversities] = useState([]);
  const [universitiesFailed, setUniversitiesFailed] = useState(false);
  const [showJsonEditMode, setShowJsonEditMode] = useState(false);
  const [jsonEditText, setJsonEditText] = useState('');
  const [jsonEditError, setJsonEditError] = useState(null);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  // Generic in-app replacement for window.confirm() — { title, message, confirmLabel, danger, onConfirm }.
  // A blocking native confirm() is exactly the kind of interaction this app's toast system was
  // built to get away from; a destructive/irreversible choice still needs an explicit two-button
  // decision (a toast alone would be wrong here), just rendered as our own modal instead.
  const [confirmModal, setConfirmModal] = useState(null);
  const [saveIndicator, setSaveIndicator] = useState(null); // 'saving' | 'saved' | null
  const [lastSavedTime, setLastSavedTime] = useState(null);
  const [copiedIndicator, setCopiedIndicator] = useState(false);
  const [showBanner, setShowBanner] = useState(false);
  const [latestDraft, setLatestDraft] = useState(null);
  // Bulk selection on the Saved Drafts list (Senior and Admin) - see BulkActionsBar: move to a status
  // and/or hand to an intern, approve, publish or delete several drafts at once.
  const [selectedDraftIds, setSelectedDraftIds] = useState(new Set());
  // A bulk action in progress - { label, done, total } - shown as a banner over the Saved Drafts
  // table (see BulkProgress) until it finishes; null when none is running.
  const [bulkProgress, setBulkProgress] = useState(null);
  const isBulkActing = !!bulkProgress;
  // Which single draft's status chip dropdown is open (only one at a time) — the status badge
  // itself becomes the quick-action control for an Admin, rather than a separate button.
  const [statusChipOpenFor, setStatusChipOpenFor] = useState(null);
  // Saved Drafts list filter, available to all three roles — 'all' or one of ALL_DRAFT_STATUSES.
  const [draftsStatusFilter, setDraftsStatusFilter] = useState('all');
  // Column-header filters on the Saved Drafts table (see utils/draftColumnFilters.js); the Status
  // column shares draftsStatusFilter with the status buttons above the table.
  const [draftColumnFilters, setDraftColumnFilters] = useState(EMPTY_COLUMN_FILTERS);
  const [showBulkPasteModal, setShowBulkPasteModal] = useState(false);
  const [bulkPasteResult, setBulkPasteResult] = useState(null);
  const [activeSectionId, setActiveSectionId] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isTogglingAllowAiEdit, setIsTogglingAllowAiEdit] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [notifications, setNotifications] = useState([]);
  // This page type's field names - lets a single field tell a multi-field paste from ordinary text
  // (see useFieldPaste in components/FieldTypes.jsx).
  const pasteFieldNames = useMemo(() => fieldNamesOf(effectiveSchemas[activePageType]), [effectiveSchemas, activePageType]);

  // The open draft's remarks history (RemarksPanel) - loaded when a draft opens or changes stage.
  // Tagged with its draft so a previous draft's remarks are never shown on the next one.
  const [draftRemarks, setDraftRemarks] = useState({ draftId: null, remarks: [] });
  const [notificationsLastReadAt, setNotificationsLastReadAt] = useState(null);
  const [showNotificationsPanel, setShowNotificationsPanel] = useState(false);
  const [globalCostSummary, setGlobalCostSummary] = useState(null);
  // Shared by every status-transition action that can carry an optional note (send-to-senior,
  // send-to-admin, revert-to-intern, revert-to-senior) — one modal instead of four near-identical
  // ones, keyed by the exact action string the backend's STATUS_ACTIONS map expects.
  const [noteModal, setNoteModal] = useState(null);
  const [noteText, setNoteText] = useState('');
  const [isSubmittingNote, setIsSubmittingNote] = useState(false);

  const autoSaveIntervalRef = useRef(null);
  const mainRef = useRef(null);
  // Mirrors the latest formData without being a dependency of the autosave-interval effect below
  // — if that effect depended on formData directly, the interval would be torn down and recreated
  // on every keystroke (every field edit produces a new formData object), so it would never
  // actually reach 30 seconds while the user keeps typing continuously. Reading through this ref
  // instead lets the interval survive edits and genuinely fire every 30s.
  const formDataRef = useRef(formData);
  useEffect(() => {
    formDataRef.current = formData;
  });
  // Same pattern for the autosave timer's closure (see saveDraftToStorage): whether this user may
  // edit the open draft, and the last content that was successfully saved, so a timer tick with
  // nothing new to save - or from a view-only reader - can skip the network call entirely.
  const isDraftOwnerRef = useRef(isDraftOwner);
  useEffect(() => {
    isDraftOwnerRef.current = isDraftOwner;
  });
  const lastSavedSnapshotRef = useRef(null);

  // Mirrors activePageType so refreshDraftsList (below) can be a stable useCallback with no
  // dependencies — it only needs the *current* value to decide whether to surface the "continue
  // your draft" banner, not to re-run the mount-once polling effect every time the user opens or
  // closes a draft.
  const activePageTypeRef = useRef(activePageType);
  useEffect(() => {
    activePageTypeRef.current = activePageType;
  });

  // The toast object is rebuilt on every render of its provider, so it's read through a ref - putting
  // it in refreshNotifications's dependencies would recreate that callback (and restart the polling
  // effect below) on every render.
  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  });
  // null until the first notifications fetch completes - that first load must not pop up every old
  // notification as if it were new.
  const seenNotificationIdsRef = useRef(null);

  const refreshNotifications = useCallback(async () => {
    try {
      const { notifications: list, lastReadAt } = await notificationsClient.listNotifications();
      setNotifications(list);
      setNotificationsLastReadAt(lastReadAt);

      // The bell's red dot is easy to miss - when something new actually arrives (a specialization
      // sent back to you, a draft waiting for review) also raise a visible pop-up for it.
      if (seenNotificationIdsRef.current === null) {
        seenNotificationIdsRef.current = new Set(list.map(n => n.id));
        const unread = list.filter(n => !lastReadAt || n.created_at > lastReadAt).length;
        if (unread > 0) {
          toastRef.current.info(`You have ${unread} unread notification${unread === 1 ? '' : 's'} - click the bell to see ${unread === 1 ? 'it' : 'them'}.`, 12000);
        }
      } else {
        const seen = seenNotificationIdsRef.current;
        const fresh = list.filter(n => !seen.has(n.id));
        fresh.forEach(n => seen.add(n.id));
        // Skip anything this user triggered themselves (e.g. an Admin's own override).
        const incoming = fresh.filter(n => n.created_by_user_id !== currentUser?.id);
        incoming.slice(0, 3).forEach(n => {
          const verb = NOTIFICATION_TYPE_VERBS[n.type] || 'updated';
          // A "took you off" notice carries where the draft went ("Reassigned to ...") - worth showing.
          const detail = n.type === 'unassigned_from_intern' && n.message ? ` (${n.message})` : '';
          toastRef.current.info(`${n.created_by_name} ${verb}: ${n.draft_label || 'a draft'}${detail}`, 15000);
        });
        if (incoming.length > 3) toastRef.current.info(`...and ${incoming.length - 3} more new notifications - click the bell.`, 15000);
      }
    } catch (e) {
      console.error('Error loading notifications', e);
    }
  }, [currentUser?.id]);

  const refreshGlobalCostSummary = useCallback(async () => {
    try {
      setGlobalCostSummary(await getGlobalCostSummary());
    } catch (e) {
      console.error('Error loading global cost summary', e);
    }
  }, []);

  // Refreshes the home screen's draft list from the server — the DB row is the canonical source
  // of truth now (an Intern and a Senior on different logins need to see the same shared draft),
  // so this replaces the old direct localStorage read. Reads activePageType through a ref (see
  // activePageTypeRef above) rather than closing over it directly, so this can stay a stable,
  // dependency-free useCallback instead of one that's recreated — and re-triggers the mount-once
  // polling effect below — every time the user opens or closes a draft.
  const refreshDraftsList = useCallback(async () => {
    try {
      const { drafts: list } = await draftsClient.listDrafts();
      setDrafts(list);

      // Admin sees every draft across every Intern/Senior, so "your unfinished draft" never
      // actually means the Admin's own work — the resume-prompt only makes sense for the two
      // roles that actually originate and edit drafts themselves.
      // An Intern is only ever pointed at a draft they actually own and can still edit - not
      // whichever draft happens to be newest in a list that shows every Intern's work.
      const resumable = currentUser?.role === 'intern'
        ? list.filter(d => ownerIdOf(d) === currentUser.id && d.status === 'intern_editing')
        : list.filter(d => d.source !== 'parser' || d.last_edited_by_user_id === currentUser?.id);
      // (A draft just sent from the micro app isn't anyone's "unfinished draft" yet - it has its
      // own tab and notification - until this senior has worked on it.)
      if (resumable.length > 0 && !activePageTypeRef.current && currentUser?.role !== 'admin') {
        setLatestDraft(resumable[0]);
        setShowBanner(true);
      }
    } catch (e) {
      console.error('Error loading drafts', e);
    }
  }, [currentUser?.role, currentUser?.id]);

  // Neither role can otherwise tell the other has acted (new draft submitted, sent back with
  // notes) without this app telling them - so the home-screen list and the notification feed are
  // polled rather than only refreshed after the current user's own actions. Each poll is a real
  // (billed) database round trip, so useActivePolling only runs while the tab is visible and the
  // person is actually around - not around the clock from every forgotten open tab.
  // Notifications drive the pop-ups and are nearly free (the server answers "nothing new" with a
  // tiny query), so they stay at 30s; the drafts list is the heavy one, so it polls every minute.
  useActivePolling(refreshNotifications, POLL_INTERVAL_MS);
  useActivePolling(refreshDraftsList, LIST_POLL_INTERVAL_MS);

  // The all-time AI cost total only shows on the home screen and moves slowly - far slower than the
  // list above, so it gets its own, much lazier poll.
  useActivePolling(refreshGlobalCostSummary, SLOW_POLL_INTERVAL_MS);

  // Mirrors draftStatus for the open-draft poll below, same reasoning as formDataRef — without
  // it, the interval (set up once per activeDraftId) would forever compare against whatever
  // status was current at the moment it was created, instead of the latest.
  const draftStatusRef = useRef(draftStatus);
  useEffect(() => {
    draftStatusRef.current = draftStatus;
  });

  // Picks up the *other* role's action on the draft currently open in this browser — chiefly, a
  // Senior reverting a draft an Intern is sitting on (locked, nothing to lose) or approving one
  // while a Senior peeked at it. Deliberately only reacts to an actual status change rather than
  // merging in form_data on every tick: this browser's own in-flight edits (not yet autosaved)
  // must never be silently overwritten by a same-status poll.
  // Asks the server only for the draft's short status record (not its multi-KB contents) and
  // fetches the full draft only when the status has actually changed. If the status endpoint isn't
  // there (a backend deploy that hasn't caught up with this frontend yet), falls back to the old
  // full-draft check rather than silently losing the "someone moved this draft" detection.
  useActivePolling(async () => {
    try {
      let draft = null;
      let status;
      try {
        ({ status } = await draftsClient.getDraftStatus(activeDraftId));
      } catch {
        ({ draft } = await draftsClient.getDraft(activeDraftId));
        status = draft.status;
      }
      if (status === draftStatusRef.current) return;

      if (!draft) ({ draft } = await draftsClient.getDraft(activeDraftId));
      dispatch({
        type: ACTIONS.LOAD_DRAFT,
        payload: {
          pageType: draft.page_type,
          draftId: draft.id,
          state: draft.form_data,
          status: draft.status,
          allowInternAiEdit: !!draft.allow_intern_ai_edit,
          prioritizedAt: draft.prioritized_at,
          wordpressUrl: draft.wordpress_url
        }
      });
      draftsClient.getCostSummary(draft.id).then(setCostSummary).catch(() => {});
    } catch (e) {
      console.error('Error polling draft for remote changes', e);
    }
  }, POLL_INTERVAL_MS, { enabled: !!activeDraftId, immediate: false });

  const unreadNotificationCount = notifications.filter(n => !notificationsLastReadAt || n.created_at > notificationsLastReadAt).length;

  const openNotificationsPanel = () => {
    setShowNotificationsPanel(v => !v);
    if (!showNotificationsPanel && unreadNotificationCount > 0) {
      notificationsClient.markNotificationsRead().then(() => {
        // Matches the server's iso_now() shape ("YYYY-MM-DDTHH:MM:SSZ") closely enough for the
        // plain string comparison above to stay correct — toISOString() is the same format with
        // extra millisecond precision, which only ever sorts later at an identical-second tie.
        setNotificationsLastReadAt(new Date().toISOString());
      }).catch(() => {});
    }
  };

  const openDraftById = (draftId) => {
    loadDraft({ id: draftId });
  };
  // From the bell or Activity, also while a page is open.
  const openBlogById = (blogId) => {
    const open = () => { setOpenBlogId(blogId); setHomeTab('blogs'); };
    if (!activePageType) { open(); return; }
    setConfirmModal({
      title: 'Leave this page?',
      message: 'Unsaved changes in the last few seconds might be lost.',
      confirmLabel: 'Open the blog',
      onConfirm: () => {
        dispatch({ type: ACTIONS.RESET });
        refreshDraftsList();
        open();
      }
    });
  };

  // The backend's iso_now() (server/db/migrations_pg/001_init.sql) already returns a full
  // "YYYY-MM-DDTHH:MM:SSZ" string, directly parseable by `new Date(...)` with no massaging.
  const parseServerTimestamp = (isoTimestamp) => new Date(isoTimestamp);

  // Derives the same per-page-type display title the old localStorage draft objects carried
  // pre-computed, from the summary fields the server extracts out of form_data_json for the list.
  const getDraftListTitle = (draft) => {
    if (draft.page_type === PAGE_TYPES.SPECIALIZATION) return draft.spec_name || 'Untitled Specialization';
    if (draft.page_type === PAGE_TYPES.COURSE) return draft.program_name || 'Untitled Course';
    if (draft.page_type === PAGE_TYPES.UNIVERSITY) return draft.university_full_name || draft.university_name || 'Untitled University';
    if (isSummaryPageType(draft.page_type)) return draft.seo_title || `Untitled ${SCHEMA_DETAILS[draft.page_type].title}`;
    return 'Untitled Page';
  };

  const isUntitledDraft = (draft) => {
    if (draft.page_type === PAGE_TYPES.SPECIALIZATION) return !(draft.spec_name || '').trim();
    if (draft.page_type === PAGE_TYPES.COURSE) return !(draft.program_name || '').trim();
    if (isSummaryPageType(draft.page_type)) return !(draft.seo_title || '').trim();
    return !(draft.university_full_name || draft.university_name || '').trim();
  };

  // dup_rank/dup_total come from the server's duplicate detection (see listDrafts in
  // server/repositories/draftsRepo.js): rank 1 is the earliest draft with a given page type +
  // university + title, higher ranks are repeats of it.
  const isDuplicateDraft = (draft) => (draft.dup_rank || 0) > 1;
  const isRepeatedDraft = (draft) => (draft.dup_total || 0) > 1;

  // "Needs my attention" pins a draft to the top of MY list - only for the person who actually has
  // to act on a bounced-back draft. prioritized_at used to pin it for everyone, which is why a
  // Senior's own revert-to-intern kept floating at the top of the Senior's list as if still theirs.
  const needsMyAttention = (draft) => !!draft.prioritized_at && (
    (currentUser.role === 'intern' && draft.status === 'intern_editing' && internMayEdit(draft, currentUser.id)) ||
    (currentUser.role === 'senior' && draft.status === 'senior_review')
  );

  const draftMatchesFilter = (draft, filter) => {
    if (filter === 'all') return true;
    if (filter === 'sent_back') return !!draft.prioritized_at;
    if (filter === 'duplicates') return isRepeatedDraft(draft);
    return draft.status === filter;
  };

  const draftMatchesSearch = (draft, query) => {
    if (!query) return true;
    const haystack = [
      draft.university_name, draft.university_full_name, getDraftListTitle(draft),
      // Its other names too, so "LPU" finds the pages of Lovely Professional University.
      ...(findUniversity(universities, draft.university_id)?.aliases || []),
      ownerNameOf(draft), draft.created_by_name, draft.submitted_by_name, draft.last_edited_by_name,
      DRAFT_STATUS_LABELS[draft.status], SCHEMA_DETAILS[draft.page_type]?.title
    ].filter(Boolean).join(' ').toLowerCase();
    return query.split(/\s+/).every(term => haystack.includes(term));
  };

  // Get display name for top bar
  const getPageDisplayName = () => {
    if (!formData) return 'Untitled Page';
    
    const uName = formData.university_name || '';
    
    if (activePageType === PAGE_TYPES.SPECIALIZATION) {
      const sName = formData.spec_name || '';
      if (!uName && !sName) return 'New Specialization Draft';
      return `${uName}${uName && sName ? ' · ' : ''}${sName}`;
    }
    
    if (activePageType === PAGE_TYPES.COURSE) {
      const cName = formData.program_name || '';
      if (!uName && !cName) return 'New Course Draft';
      return `${uName}${uName && cName ? ' · ' : ''}${cName}`;
    }
    
    if (activePageType === PAGE_TYPES.UNIVERSITY) {
      if (!uName) return 'New University Draft';
      return uName;
    }

    if (isSummaryPageType(activePageType)) {
      return formData.seo_title || `New ${SCHEMA_DETAILS[activePageType].title}`;
    }

    return 'Untitled Draft';
  };

  // Expand all sections by default when a schema is loaded
  useEffect(() => {
    if (activePageType) {
      const schema = schemas[activePageType];
      if (schema) {
        const initialExpanded = {};
        schema.sections.forEach(sec => {
          initialExpanded[sec.id] = true;
        });
        // eslint-disable-next-line react-hooks/set-state-in-effect -- resets local expand/collapse UI state when the page type changes
        setExpandedSections(initialExpanded);
      }
      setShowValidationErrors(false);
      setSaveIndicator(null);
    }
  }, [activePageType]);

  // Static pre-generate cost estimate (no API call made) — fetched once per page type so it's
  // ready by the time the Intern's "Generate All AI Fields" button becomes actionable.
  useEffect(() => {
    if (!activePageType) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clears a stale estimate from the previously active page type
      setPricingEstimate(null);
      return;
    }
    if (isSummaryPageType(activePageType)) {
      setPricingEstimate(null);
      return;
    }
    let cancelled = false;
    getPricingEstimate(activePageType)
      .then(data => { if (!cancelled) setPricingEstimate(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activePageType]);

  useEffect(() => {
    let cancelled = false;
    listUniversities()
      .then(list => { if (!cancelled) { setUniversities(list); setUniversitiesFailed(false); } })
      .catch(e => { console.error('Error loading the university list', e); if (!cancelled) setUniversitiesFailed(true); });
    return () => { cancelled = true; };
  }, [activePageType]);

  // Fetches the option list(s) behind every SEARCHABLE_SELECT field on the active schema (e.g. a
  // course/specialization page's Linked University, a specialization's Linked Course) — derived
  // from the schema itself rather than hardcoded per page type, so a future page/field reusing
  // this component picks up the right list automatically.
  useEffect(() => {
    const schema = activePageType && schemas[activePageType];
    if (!schema) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clears stale options from the previously active page type
      setDirectoryOptions({});
      return;
    }
    const neededTypes = new Set();
    schema.sections.forEach(sec => sec.fields.forEach(f => {
      if (f.type === 'SEARCHABLE_SELECT' && f.directoryPageType) neededTypes.add(f.directoryPageType);
    }));
    if (!neededTypes.size) {
      setDirectoryOptions({});
      return;
    }

    let cancelled = false;
    Promise.all([...neededTypes].map(pageType =>
      listDirectoryEntries(pageType).then(data => {
        // Course entries carry their own university name (secondary_label) so a same-named
        // course at a different university reads unambiguously ("MBA in Finance — NMIMS") and so
        // the course list can be scoped to whichever university the draft's own Linked University
        // field currently names (see the scopedByFieldKey handling in renderField below).
        const entries = pageType === 'course'
          ? data.entries.map(e => ({
              value: e.secondary_label ? `${e.display_name} — ${e.secondary_label}` : e.display_name,
              universityName: e.secondary_label || null
            }))
          : data.entries.map(e => e.display_name);
        return [pageType, entries];
      })
    )).then(pairs => {
      if (!cancelled) setDirectoryOptions(Object.fromEntries(pairs));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [activePageType]);

  // Scroll-spy: highlights whichever section is currently in view in the sidebar nav
  useEffect(() => {
    if (!activePageType) return;
    const schema = effectiveSchemas[activePageType];
    if (!schema) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter(e => e.isIntersecting);
        if (visible.length === 0) return;
        visible.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        setActiveSectionId(visible[0].target.id.replace('section-', ''));
      },
      { root: mainRef.current, rootMargin: '-10% 0px -70% 0px', threshold: 0 }
    );

    schema.sections.forEach(sec => {
      const el = document.getElementById(`section-${sec.id}`);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [activePageType, expandedSections, effectiveSchemas]);

  // Set up 30-second Auto-save
  useEffect(() => {
    if (activePageType && activeDraftId) {
      // A different draft just opened - nothing has been saved for it yet from this session.
      lastSavedSnapshotRef.current = null;
      // Clear previous interval if active
      if (autoSaveIntervalRef.current) {
        clearInterval(autoSaveIntervalRef.current);
      }

      autoSaveIntervalRef.current = setInterval(() => {
        saveDraftToStorage(true);
      }, 30000);
    }

    return () => {
      if (autoSaveIntervalRef.current) {
        clearInterval(autoSaveIntervalRef.current);
      }
    };
    // formData intentionally excluded — see formDataRef above. Including it here would reset
    // this interval on every keystroke, and the callback reads formDataRef.current instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePageType, activeDraftId]);

  // The open draft's remarks history: loaded when a draft opens and again when it changes stage
  // (a hand-off is what adds a remark). One small query, never polled.
  useEffect(() => {
    if (!activeDraftId) return undefined;
    let cancelled = false;
    draftsClient.getDraftRemarks(activeDraftId)
      .then(({ remarks }) => { if (!cancelled) setDraftRemarks({ draftId: activeDraftId, remarks: remarks || [] }); })
      .catch(e => console.error('Error loading remarks', e));
    return () => { cancelled = true; };
  }, [activeDraftId, draftStatus]);

  // Save draft function — hoisted function declaration for the same reason as
  // refreshDraftsList above (safely referenced by the autosave effect regardless of textual order).
  async function saveDraftToStorage(isAuto = false) {
    if (!activePageType || !activeDraftId) return;

    // The 30s autosave used to rewrite the whole draft on every tick whether or not anything had
    // been typed - and for a view-only reader, whose edits the server discards anyway. Each of those
    // is a billed database write plus a full-draft response. Skip when there's nothing new to save.
    if (isAuto) {
      if (!isDraftOwnerRef.current) return;
      if (JSON.stringify(formDataRef.current) === lastSavedSnapshotRef.current) return;
    }

    setSaveIndicator('saving');
    const sent = formDataRef.current;
    const snapshot = JSON.stringify(sent);

    try {
      // Reads through the ref rather than the closed-over formData — the autosave interval below
      // is set up once per draft (not recreated on every keystroke), so its callback is running
      // whichever closure of this function existed at that point; formDataRef.current is always
      // current regardless of which render created that closure.
      const { draft: saved, skippedKeys } = await draftsClient.saveDraft(activeDraftId, sent);
      // Should be empty in normal use (locked inputs are disabled client-side) — if the server
      // ever silently drops a locked field's change, it's worth knowing about during development.
      if (skippedKeys?.length) console.warn('[saveDraftToStorage] server skipped locked field(s):', skippedKeys);
      lastSavedSnapshotRef.current = snapshot;
      // The server matches the university to the shared list as it saves (an older draft's name, say):
      // take over what it settled on, unless the university was changed here in the meantime.
      const universityOf = (data) => ({ [UNIVERSITY_ID_KEY]: universityIdOf(data), [UNIVERSITY_NAME_KEY]: data?.[UNIVERSITY_NAME_KEY] || '' });
      const sameUniversity = (a, b) => JSON.stringify(universityOf(a)) === JSON.stringify(universityOf(b));
      if (hasUniversity(activePageType) && saved?.form_data && !sameUniversity(saved.form_data, sent) && sameUniversity(formDataRef.current, sent)) {
        const fields = universityOf(saved.form_data);
        dispatch({ type: ACTIONS.BULK_UPDATE_FIELDS, payload: { fields } });
        lastSavedSnapshotRef.current = JSON.stringify({ ...sent, ...fields });
      }
      setLastSavedTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setSaveIndicator('saved');
      // The list refreshes itself every poll - only a manual save needs it right now (an autosave
      // used to fire this extra full list query every 30s on top of the poll).
      if (!isAuto) refreshDraftsList();

      // On a manual save (not the 30s autosave, to avoid API spam), give every AI-eligible field
      // that already has content but has never been AI-touched a permanent field_records row —
      // this is how purely writer-typed content still gets "source: writer" recorded per spec,
      // without any extra UI. Fields Generate/Regenerate/Accept/Reject already touched are left
      // alone (onlyIfMissing: true is a no-op if a row exists).
      if (!isAuto) {
        const schema = effectiveSchemas[activePageType];
        if (schema) {
          schema.sections.forEach(sec => {
            sec.fields.forEach(field => {
              if (!field.aiAssist) return;
              const val = formDataRef.current[field.key];
              const hasValue = !!val && String(val).trim() !== '' && val !== '<p></p>';
              if (!hasValue) return;

              syncFieldRecord({
                draftId: activeDraftId,
                pageType: activePageType,
                fieldKey: field.key,
                generatedContent: null,
                approvedContent: val,
                source: 'writer',
                status: 'accepted',
                onlyIfMissing: true
              });
            });
          });
        }
      }
    } catch (e) {
      console.error('Error saving draft', e);
      // Another intern picked up this micro app page first (see claimFromBucket on the server): say
      // so, and refresh the list so the page shows as theirs (view only) from now on.
      if (e.code === 'taken_by_another_intern') {
        setSaveIndicator(null);
        toast.error(e.message);
        refreshDraftsList();
        return;
      }
    }

    setTimeout(() => {
      setSaveIndicator(null);
    }, 2500);
  }

  // This page type's AI fields under the Admin's field settings, in the shape the batch endpoint takes.
  const getAiAssistFieldsForGeneration = () => aiFieldsOf(effectiveSchemas[activePageType]);

  // The open draft's Hero / Certificate images: whether uploads are possible (Cloudinary set up), the
  // limits, and each uploaded file's details (see ImageField). Fetched once per draft opened.
  const [draftImages, setDraftImages] = useState(null);
  useEffect(() => {
    if (!activeDraftId) return undefined;
    let cancelled = false;
    draftsClient.getDraftImages(activeDraftId)
      .then(info => { if (!cancelled) setDraftImages({ ...info, draftId: activeDraftId }); })
      .catch(e => console.error('Error loading draft images', e));
    return () => { cancelled = true; };
  }, [activeDraftId]);
  const imageInfo = draftImages?.draftId === activeDraftId ? draftImages : null;
  const handleImageUploaded = (fieldKey, { url, image }) => {
    // The server has already stored it on the draft; this keeps the form (and its autosave) in step.
    handleFieldChange(fieldKey, url);
    setDraftImages(prev => (prev && prev.draftId === activeDraftId
      ? { ...prev, images: [...(prev.images || []).filter(i => i.url !== url), image] }
      : prev));
  };

  // Real running cost total, computed server-side from this draft's actual generation/evaluation
  // rows. Refreshed after any action that spends tokens (batch generate, per-field regenerate).
  const refreshCostSummary = async () => {
    if (!activeDraftId) return;
    try {
      const data = await draftsClient.getCostSummary(activeDraftId);
      setCostSummary(data);
    } catch (e) {
      console.error('Error loading cost summary', e);
    }
  };

  // Senior/Admin: hand a draft to an Intern (or clear the assignment with userId null). The server
  // notifies the new assignee; this just refreshes the list so the new owner shows everywhere.
  // Throws on failure (after toasting) so the dropdown stays open for a retry.
  const handleAssignDraft = async (draftId, userId, internName) => {
    try {
      const { handedOver } = await draftsClient.assignDraft(draftId, userId);
      await refreshDraftsList();
      // A micro app draft waiting in Senior Review goes to Intern Editing with its intern (see the
      // server's assignDraftTo), so the intern can start on it.
      const cleared = drafts.find(d => d.id === draftId)?.source === 'parser'
        ? "Assignment cleared - this page is back in the interns' bucket for any intern to pick up."
        : 'Assignment cleared - this draft is back with its creator.';
      toast.success(!userId
        ? cleared
        : handedOver
          ? `Assigned to ${internName} and moved to Intern Editing so they can work on it - they've been notified.`
          : `Assigned to ${internName} - they've been notified.`);
    } catch (e) {
      console.error('Error assigning draft', e);
      toast.error(e.message || 'Failed to assign this draft');
      throw e;
    }
  };

  const loadAssignableInterns = async () => (await draftsClient.listAssignableInterns()).interns;

  // Drives both "Generate All AI Fields" (onlyEmpty: false) and the post-revert "Generate Empty
  // Fields" (onlyEmpty: true). Saves current facts to the DB first — the server's emptiness check
  // for onlyEmpty runs against the stored draft, not this browser's in-memory state.
  const handleGenerateAllFields = async (onlyEmpty) => {
    if (!activeDraftId || isGenerating) return;
    const fields = getAiAssistFieldsForGeneration();
    if (!fields.length) return;

    setIsGenerating(true);
    try {
      await draftsClient.saveDraft(activeDraftId, formData);
      const { draft, failures } = await draftsClient.generateAllFields(activeDraftId, {
        fields, facts: aiFacts, onlyEmpty
      });
      dispatch({
        type: ACTIONS.MERGE_FIELDS,
        payload: { formData: draft.form_data, status: draft.status }
      });
      refreshDraftsList();
      refreshCostSummary();
      // Successful fields are already saved — the draft stays with the Intern (server keeps
      // status at intern_editing when failures exist) so "Generate Empty Fields" can retry just
      // the ones that failed, without re-billing the fields that already succeeded.
      if (failures && failures.length) {
        // Surface the actual cause (deduped - a systemic problem like an exhausted API balance
        // fails every field with the identical message) instead of just the field names.
        const reasons = [...new Set(failures.map(f => f.error).filter(Boolean))].slice(0, 2).join(' | ');
        toast.error(`${failures.length} field(s) failed to generate (${failures.map(f => f.fieldKey).join(', ')})${reasons ? ` - ${reasons}` : ''}. Click Generate again to retry just those.`);
      } else {
        toast.success('All AI fields generated — this draft is now with the Senior for review.');
      }
    } catch (e) {
      console.error('Error generating AI fields', e);
      toast.error(e.message || 'Failed to generate AI fields');
    } finally {
      setIsGenerating(false);
    }
  };

  // Config for each action the shared note modal (see below) can fire — action must match a key
  // in the backend's STATUS_ACTIONS map exactly.
  const NOTE_MODAL_CONFIG = {
    'send-to-senior': {
      heading: 'Send to Senior', icon: Check,
      helperText: "The Senior will see this note when they open this draft — flag anything you want them to double-check.",
      placeholder: 'e.g. Left the fee figures as given in the university brochure, please confirm...',
      submitLabel: 'Send to Senior', submittingLabel: 'Sending…',
      toastMessage: 'Sent to Senior for review.'
    },
    'send-to-admin': {
      heading: 'Send to Admin', icon: Check,
      helperText: "The Admin will see this note when they open this draft — flag anything you want them to double-check before publishing.",
      placeholder: 'e.g. Rewrote the About section per the new style guide, everything else is untouched...',
      submitLabel: 'Send to Admin', submittingLabel: 'Sending…',
      toastMessage: 'Sent to Admin for review.'
    },
    'revert-to-intern': {
      heading: 'Revert to Intern', icon: CornerDownRight,
      helperText: "The Intern will see these notes when they open this draft — describe what needs fixing so they don't have to guess.",
      placeholder: "e.g. The eligibility section is missing the work-experience requirement, and the fee figures don't match the university's page...",
      submitLabel: 'Send Back to Intern', submittingLabel: 'Sending…',
      toastMessage: 'Sent back to the Intern with your notes.'
    },
    'revert-to-senior': {
      heading: 'Revert to Senior', icon: CornerDownRight,
      helperText: 'The Senior will see these notes when they open this draft — describe what needs fixing before it comes back to you.',
      placeholder: 'e.g. Tone is off for the hero section, and the placement stats need a source citation...',
      submitLabel: 'Send Back to Senior', submittingLabel: 'Sending…',
      toastMessage: 'Sent back to the Senior with your notes.'
    }
  };

  const openNoteModal = (action) => {
    setNoteText('');
    setNoteModal(action);
  };

  const handleSubmitNoteAction = async () => {
    if (!activeDraftId || !noteModal) return;
    if ((noteModal === 'send-to-senior' || noteModal === 'send-to-admin') && !currentValidation.isValid) {
      toast.error('This draft still has required fields missing — fill them in before sending it onward.');
      return;
    }
    setIsSubmittingNote(true);
    try {
      const { draft } = await draftsClient.setDraftStatus(activeDraftId, noteModal, noteText.trim() || undefined);
      dispatch({ type: ACTIONS.SET_DRAFT_STATUS, payload: { status: draft.status, prioritizedAt: draft.prioritized_at } });
      refreshDraftsList();
      toast.success(NOTE_MODAL_CONFIG[noteModal].toastMessage);
      setNoteModal(null);
      setNoteText('');
    } catch (e) {
      console.error(`Error performing "${noteModal}"`, e);
      toast.error(e.message || 'Failed to update this draft');
    } finally {
      setIsSubmittingNote(false);
    }
  };

  const handleApproveDraft = async () => {
    if (!activeDraftId) return;
    if (!currentValidation.isValid) {
      toast.error('This draft still has required fields missing — it cannot be approved yet.');
      return;
    }
    try {
      const { draft } = await draftsClient.approveDraft(activeDraftId);
      dispatch({ type: ACTIONS.SET_DRAFT_STATUS, payload: { status: draft.status, prioritizedAt: draft.prioritized_at } });
      refreshDraftsList();
      toast.success('Draft approved.');
    } catch (e) {
      console.error('Error approving draft', e);
      toast.error(e.message || 'Failed to approve draft');
    }
  };

  const handleReopenDraft = async () => {
    if (!activeDraftId) return;
    try {
      const { draft } = await draftsClient.reopenDraft(activeDraftId);
      dispatch({ type: ACTIONS.SET_DRAFT_STATUS, payload: { status: draft.status, prioritizedAt: draft.prioritized_at } });
      refreshDraftsList();
      toast.info('Reopened for corrections.');
    } catch (e) {
      console.error('Error reopening draft', e);
      toast.error(e.message || 'Failed to reopen draft');
    }
  };

  const handlePublishToWordPress = async () => {
    if (!activeDraftId || isPublishing) return;
    setIsPublishing(true);
    try {
      const { draft, skipped = [], recreated, chatbot, images = [], imageWarnings = [] } = await draftsClient.publishToWordPress(activeDraftId);
      dispatch({ type: ACTIONS.SET_WORDPRESS_URL, payload: { wordpressUrl: draft.wordpress_url } });
      refreshDraftsList();
      toast.success(recreated
        ? 'The page published earlier was gone from WordPress (deleted or in Trash), so a new page was created — live now.'
        : 'Published to WordPress — live now.');
      // What had no matching field on the WordPress site (or no page to link to yet) - published
      // without it, so the Admin knows what to add there by hand.
      if (skipped.length) toast.info(`Not sent to WordPress: ${skipped.join('; ')}`, 20000);
      // The Hero / Certificate images: which went on the page, and which couldn't (the page is live without those).
      const attached = images.filter(i => i.status === 'uploaded' || i.status === 'reused')
        .map(i => (i.field === 'hero_image' ? 'hero image (Featured Image)' : 'certificate image'));
      if (attached.length) toast.info(`Images attached: ${attached.join(' and ')}.`);
      if (imageWarnings.length) toast.error(`Published, but ${imageWarnings.join('; ')}. Publish again to retry.`, 20000);
      // The chatbot's copy goes in the background; say so, or why it wasn't sent.
      if (chatbot?.status === 'queued') toast.info('Also sent to the chatbot - it updates its catalog within a few minutes.');
      else if (chatbot?.status === 'skipped' && chatbot.reason && !/only takes/.test(chatbot.reason)) toast.info(`Not sent to the chatbot: ${chatbot.reason}.`, 12000);
    } catch (e) {
      console.error('Error publishing to WordPress', e);
      toast.error(e.message || 'Failed to publish to WordPress');
    } finally {
      setIsPublishing(false);
    }
  };

  // Publishing again after the first time: replaces the page's content on WordPress with this draft,
  // or recreates the page if it was deleted/trashed there. Confirmed first, since it overwrites any
  // edits made directly in WordPress.
  const handleRepublishToWordPress = () => {
    setConfirmModal({
      title: 'Re-publish to WordPress?',
      message: "This sends the current draft to WordPress again and replaces the page's content there, so any edits made directly in WordPress will be overwritten. If the page was deleted or moved to Trash in WordPress, a new page is created.",
      confirmLabel: 'Re-publish',
      onConfirm: handlePublishToWordPress
    });
  };

  // Fires the Admin's direct status-jump straight from the Saved Drafts list's status chip, no
  // need to open the draft first — the server still enforces the one safety check that matters
  // (every required field must be complete before landing on 'approved'), so this can't be used
  // to mark an incomplete draft as done, but every other jump is unrestricted for an Admin.
  const handleAdminSetStatus = async (draftId, targetStatus, e) => {
    e.stopPropagation();
    setStatusChipOpenFor(null);
    try {
      await draftsClient.adminSetDraftStatus(draftId, targetStatus);
      toast.success('Status updated.');
      refreshDraftsList();
    } catch (err) {
      toast.error(err.message || 'Failed to update status');
    }
  };

  // Closes whichever status chip dropdown is open on any click outside it — only attached while
  // one is actually open, same pattern as SearchableSelect's own outside-click handling. Must
  // check containment (not just "any mousedown") or a mousedown on a dropdown action button would
  // close the dropdown — unmounting that button — before its own click handler ever fires.
  useEffect(() => {
    if (!statusChipOpenFor) return;
    const handleClickOutside = (e) => {
      if (!e.target.closest('[data-status-chip-root]')) setStatusChipOpenFor(null);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [statusChipOpenFor]);

  const toggleDraftSelected = (draftId, e) => {
    e.stopPropagation();
    setSelectedDraftIds(prev => {
      const next = new Set(prev);
      if (next.has(draftId)) next.delete(draftId); else next.add(draftId);
      return next;
    });
  };

  // Selects/deselects all *currently visible* drafts (respecting the status filter) rather than
  // every draft ever — selecting all while filtered to "Admin Review" shouldn't silently also
  // select unrelated Intern Editing drafts the user can't even see right now.
  const toggleSelectAllDrafts = (visibleDrafts) => {
    setSelectedDraftIds(prev => (visibleDrafts.every(d => prev.has(d.id)) ? new Set() : new Set(visibleDrafts.map(d => d.id))));
  };

  // Shared by both bulk actions below — only ever calls the action on drafts whose current status
  // actually qualifies (mirrors the same requirement the single-draft button enforces), so a
  // careless "Select All" followed by "Approve Selected" can't fire off a wave of requests that
  // were only ever going to 403. Per-draft failures beyond that (e.g. WordPress unreachable) are
  // still tolerated individually rather than aborting the whole batch — same reasoning as
  // generateAllAiFields's partial-failure handling.
  // `sequential`: one draft at a time instead of all at once - used for publishing, where each draft
  // is several requests to WordPress and a burst of them from our server is what Cloudflare's bot
  // check challenges.
  // `selectedIds`: the ticked drafts still shown under the current search and filters.
  const runBulkDraftAction = async (selectedIds, eligibleStatuses, actionFn, actionLabel, { sequential = false, progressLabel } = {}) => {
    if (!selectedIds.length || isBulkActing) return;

    const eligibleIds = drafts.filter(d => selectedIds.includes(d.id) && eligibleStatuses.includes(d.status)).map(d => d.id);
    const skipped = selectedIds.length - eligibleIds.length;
    if (!eligibleIds.length) {
      toast.error(`None of the selected drafts are eligible for ${actionLabel.toLowerCase()} right now.`);
      return;
    }

    const n = eligibleIds.length;
    const results = await trackBulk(progressLabel(n, n === 1 ? 'draft' : 'drafts'), n, async (onProgress) => {
      let finished = 0;
      const settle = (promise) => promise.then(
        (value) => { onProgress(++finished); return { status: 'fulfilled', value }; },
        (reason) => { onProgress(++finished); return { status: 'rejected', reason }; }
      );
      if (!sequential) return Promise.all(eligibleIds.map(id => settle(actionFn(id))));
      const out = [];
      for (const id of eligibleIds) out.push(await settle(actionFn(id)));
      return out;
    });
    const succeeded = results.filter(r => r.status === 'fulfilled').length;
    const failed = results.length - succeeded;

    let message = `${actionLabel}: ${succeeded} succeeded`;
    if (failed) message += `, ${failed} failed`;
    if (skipped) message += `, ${skipped} skipped (not eligible)`;
    // Why the first one failed - otherwise a Cloudflare block or a WordPress rejection is invisible here.
    const firstFailure = results.find(r => r.status === 'rejected')?.reason?.message;
    if (firstFailure) message += `. First failure: ${firstFailure}`;
    (succeeded ? toast.success : toast.error)(`${message}${firstFailure ? '' : '.'}`, firstFailure ? 20000 : undefined);

    setSelectedDraftIds(new Set());
    refreshDraftsList();
  };

  const handleBulkApprove = (ids) => runBulkDraftAction(ids, ['admin_review'], (id) => draftsClient.approveDraft(id), 'Mass approve', { progressLabel: (n, drafts) => `Approving ${n} ${drafts}` });
  const handleBulkPublish = (ids) => runBulkDraftAction(ids, ['approved'], (id) => draftsClient.publishToWordPress(id), 'Mass publish', { sequential: true, progressLabel: (n, drafts) => `Publishing ${n} ${drafts} to WordPress, one at a time` });

  // Runs `work(onProgress)` with the progress banner up: `label` says what's happening, `total` how
  // many drafts; work calls onProgress(doneSoFar) as it goes.
  const trackBulk = async (label, total, work) => {
    setBulkProgress({ label, done: 0, total });
    try {
      return await work((done) => setBulkProgress(prev => (prev ? { ...prev, done } : prev)));
    } finally {
      setBulkProgress(null);
    }
  };

  // Closing or reloading the tab mid-way would stop the rest of a bulk action: the browser asks first.
  useEffect(() => {
    if (!bulkProgress) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [bulkProgress]);

  const handleToggleAllowInternAiEdit = async () => {
    if (!activeDraftId || isTogglingAllowAiEdit) return;
    setIsTogglingAllowAiEdit(true);
    try {
      const { draft } = await draftsClient.setAllowInternAiEdit(activeDraftId, !allowInternAiEdit);
      dispatch({ type: ACTIONS.SET_ALLOW_INTERN_AI_EDIT, payload: { allow: !!draft.allow_intern_ai_edit } });
    } catch (e) {
      console.error('Error toggling allow_intern_ai_edit', e);
      toast.error(e.message || 'Failed to update setting');
    } finally {
      setIsTogglingAllowAiEdit(false);
    }
  };

  const startNewForm = async (pageType) => {
    refreshFieldSettings();
    try {
      const { draft } = await draftsClient.createDraft(pageType);
      const initial = getInitialState(pageType);
      dispatch({
        type: ACTIONS.START_FORM,
        payload: { pageType, draftId: draft.id, initialState: initial }
      });
      setShowBanner(false);
    } catch (e) {
      console.error('Error creating draft', e);
    }
  };

  const loadDraft = async (draftSummary) => {
    refreshFieldSettings();
    try {
      const { draft } = await draftsClient.getDraft(draftSummary.id);
      dispatch({
        type: ACTIONS.LOAD_DRAFT,
        payload: {
          pageType: draft.page_type,
          draftId: draft.id,
          state: draft.form_data,
          status: draft.status,
          allowInternAiEdit: !!draft.allow_intern_ai_edit,
          prioritizedAt: draft.prioritized_at,
          wordpressUrl: draft.wordpress_url
        }
      });
      setShowBanner(false);
      draftsClient.getCostSummary(draft.id).then(setCostSummary).catch(() => {});
    } catch (e) {
      console.error('Error loading draft', e);
    }
  };

  const deleteDraft = async (draftId, e) => {
    e.stopPropagation();
    try {
      await draftsClient.deleteDraft(draftId);
      const filtered = drafts.filter(d => d.id !== draftId);
      setDrafts(filtered);
      if (latestDraft && latestDraft.id === draftId) {
        setLatestDraft(filtered[0] || null);
        if (filtered.length === 0) {
          setShowBanner(false);
        }
      }
    } catch (e) {
      console.error('Error deleting draft', e);
    }
  };

  const resetToHome = () => {
    setConfirmModal({
      title: 'Go back to home?',
      message: 'Unsaved changes in the last few seconds might be lost.',
      confirmLabel: 'Go Back',
      onConfirm: () => {
        if (autoSaveIntervalRef.current) {
          clearInterval(autoSaveIntervalRef.current);
        }
        dispatch({ type: ACTIONS.RESET });
        refreshDraftsList();
      }
    });
  };

  // Deletes the drafts SHOWN in the list it's clicked in - only those the current search and filters
  // leave on screen, in that tab (Drafts, or From Micro App). It used to delete the whole tab whatever
  // the filters showed, which once emptied the Drafts tab by mistake. `filtered`: a filter is active.
  const deleteShownDrafts = (list, filtered) => {
    const ids = list.map(d => d.id);
    const names = list.slice(0, 5).map(getDraftListTitle).join(', ');
    setConfirmModal({
      title: filtered ? `Delete the ${ids.length} drafts shown?` : `Delete all ${ids.length} drafts in this tab?`,
      message: `${names}${list.length > 5 ? ` and ${list.length - 5} more` : ''}.${filtered ? ' Only the drafts matching the current search and filters are deleted.' : ' No search or filter is on, so this is every draft in this tab.'} This can't be undone.`,
      confirmLabel: `Delete ${ids.length}`,
      danger: true,
      onConfirm: async () => {
        try {
          const { done, failed } = await trackBulk(`Deleting ${ids.length} draft${ids.length === 1 ? '' : 's'}`, ids.length, (onProgress) => runBulkInChunks(ids, { action: 'delete' }, onProgress));
          const gone = new Set(done);
          setDrafts(prev => prev.filter(d => !gone.has(d.id)));
          setSelectedDraftIds(prev => new Set([...prev].filter(id => !gone.has(id))));
          if (latestDraft && gone.has(latestDraft.id)) {
            setLatestDraft(null);
            setShowBanner(false);
          }
          if (failed.length) toast.error(`${done.length} deleted, ${failed.length} not - first: ${failed[0].error}`, 20000);
          else toast.success(`${done.length} draft${done.length === 1 ? '' : 's'} deleted.`);
        } catch (e) {
          console.error('Error deleting drafts', e);
          toast.error(e.message || 'Failed to delete the drafts');
        }
      }
    });
  };

  // Field change handler
  const handleFieldChange = (key, value) => {
    dispatch({
      type: ACTIONS.UPDATE_FIELD,
      payload: { key, value }
    });
  };

  // The page's university was picked from the list (null: cleared). On a University page the list also
  // has the full name - it goes in and out with the pick, unless someone wrote their own.
  const handleUniversityPick = (university) => {
    const fields = { [UNIVERSITY_ID_KEY]: university?.id ?? null, [UNIVERSITY_NAME_KEY]: university?.shortName ?? '' };
    const fullNameField = activePageType === PAGE_TYPES.UNIVERSITY && findSchemaField(effectiveSchemas[activePageType], 'university_full_name');
    if (fullNameField && canEditField(fullNameField, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument })) {
      const current = String(formData.university_full_name || '').trim();
      const previous = findUniversity(universities, formData[UNIVERSITY_ID_KEY]);
      if (!current || current === previous?.officialName) fields.university_full_name = university?.officialName ?? '';
    }
    dispatch({ type: ACTIONS.BULK_UPDATE_FIELDS, payload: { fields } });
  };

  // A blog / category summary was written from an uploaded document: open its draft in the editor.
  const handleSummaryCreated = async (result) => {
    setShowSummaryUpload(false);
    await loadDraft(result.draft);
    refreshDraftsList();
    const kind = SCHEMA_DETAILS[result.draft.page_type]?.title || 'Page';
    if (result.existed) toast.info('This document was already summarized - opened the draft made from it.');
    else if (result.seoError) toast.error(`The summary is written, but the SEO title and description couldn't be (${result.seoError}). Use Regenerate on those two fields.`);
    else toast.success(`${kind} summary written - check it, then send it on for review.`);
  };

  // Rewrites one AI field of a blog / category draft from its document. Asks first when the field was
  // changed by hand since the AI wrote it (generated_values keeps what the AI last wrote).
  const sameText = (a, b) => String(a || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() === String(b || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const regenerateSummaryField = (fieldKey, label) => {
    const run = async () => {
      setRegeneratingField(fieldKey);
      try {
        const { value } = await draftsClient.regenerateSummaryField(activeDraftId, fieldKey);
        handleFieldChange(fieldKey, value);
        handleFieldChange('generated_values', { ...(formDataRef.current.generated_values || {}), [fieldKey]: value });
        toast.success(`${label} rewritten from the document.`);
        refreshCostSummary();
      } catch (e) {
        toast.error(e.message || `Couldn't regenerate the ${label.toLowerCase()}.`);
      } finally {
        setRegeneratingField(null);
      }
    };
    const current = formData[fieldKey];
    const editedByHand = String(current || '').replace(/<[^>]+>/g, '').trim() && !sameText(current, formData.generated_values?.[fieldKey]);
    if (editedByHand) {
      setConfirmModal({
        title: `Replace your edits to the ${label.toLowerCase()}?`,
        message: 'This field was changed by hand. Regenerating replaces it with new text written from the document.',
        confirmLabel: 'Regenerate',
        onConfirm: run
      });
    } else {
      run();
    }
  };

  // Collapsible toggle
  const toggleSection = (sectionId) => {
    setExpandedSections(prev => ({
      ...prev,
      [sectionId]: !prev[sectionId]
    }));
  };

  // Scroll to section element
  const scrollToSection = (sectionId) => {
    const el = document.getElementById(`section-${sectionId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Escapes text before it's ever inserted into the dangerouslySetInnerHTML preview below —
  // field values (including AI-generated content) can legitimately contain "<"/">"/"&", and
  // without this they'd render as raw HTML in the preview pane instead of literal text.
  const escapeHtml = (str) => str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // JSON syntax highlighter styling helper
  const highlightJSON = (jsonObj) => {
    const jsonStr = JSON.stringify(jsonObj, null, 2);
    if (!jsonStr) return '';
    return jsonStr.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
      (match) => {
        let cls = 'text-emerald-400 font-medium'; // numbers / booleans
        if (/^"/.test(match)) {
          if (/:$/.test(match)) {
            cls = 'text-sky-300 font-semibold'; // keys
          } else {
            cls = 'text-amber-200'; // strings
          }
        } else if (/true|false/.test(match)) {
          cls = 'text-violet-400 font-semibold';
        } else if (/null/.test(match)) {
          cls = 'text-gray-400 italic';
        }
        return `<span class="${cls}">${escapeHtml(match)}</span>`;
      }
    );
  };

  const handleCopyJSON = (payload) => {
    navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    setCopiedIndicator(true);
    setTimeout(() => {
      setCopiedIndicator(false);
    }, 2000);
  };

  // Maps every parsed [key, value] pair onto the matching field in the active schema (by field
  // key or label) and fills it in directly — mirrors Vercel's "paste the whole .env at once" flow.
  // Repeater-shaped tables (a "Fee Plans" header line followed by rows) are pulled out first via
  // extractRepeaterBlocks and routed to the matching repeater, appended to whatever rows already
  // exist — everything left over goes through the normal flat key:value line parser as before.
  const applyBulkPaste = (text) => {
    const schema = effectiveSchemas[activePageType];
    if (!schema) return;

    const flatFields = [];
    const repeaterFields = [];
    schema.sections.forEach(sec => {
      sec.fields.forEach(f => (f.type === 'REPEATER' ? repeaterFields : flatFields).push(f));
    });

    const fieldsByKey = {};
    const fieldsByLabel = {};
    flatFields.forEach(f => {
      fieldsByKey[f.key] = f;
      fieldsByLabel[normalizeKey(f.label)] = f;
    });

    const matchedLabels = [];
    const lockedLabels = [];
    const unmatched = [];

    const { blocks: repeaterBlocks, remainingText } = extractRepeaterBlocks(text, repeaterFields);

    repeaterBlocks.forEach(({ repeaterField, rows }) => {
      if (!canEditField(repeaterField, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument })) {
        lockedLabels.push(repeaterField.label);
        return;
      }
      const existingRows = formData[repeaterField.key] || [];
      handleFieldChange(repeaterField.key, [...existingRows, ...rows]);
      matchedLabels.push(`${repeaterField.label} (${rows.length} row${rows.length === 1 ? '' : 's'})`);
    });

    parseBulkPasteLines(remainingText).forEach(([rawKey, rawValue]) => {
      const normalized = normalizeKey(rawKey);
      const field = fieldsByKey[normalized] || fieldsByLabel[normalized];
      if (!field) {
        unmatched.push(rawKey);
        return;
      }

      // Images are uploaded in their field, never pasted in as an address.
      if (field.type === 'IMAGE') {
        unmatched.push(rawKey);
        return;
      }

      // Mirrors the JSON edit-mode's canEditField filtering (Phase 6) — pasting text was the one
      // remaining path that could set a locked field's value straight through the disabled input.
      if (!canEditField(field, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument })) {
        lockedLabels.push(field.label);
        return;
      }

      // A pasted university name counts once it's matched to the shared list; one that isn't stays
      // visible in the field, which asks for a pick.
      if (field.type === 'UNIVERSITY') {
        const fields = universityFieldsFor(rawValue, universities);
        dispatch({ type: ACTIONS.BULK_UPDATE_FIELDS, payload: { fields } });
        matchedLabels.push(fields[UNIVERSITY_ID_KEY] ? field.label : `${field.label} (not matched to the list - pick it)`);
        return;
      }

      const value = field.type === 'RICH_TEXT'
        ? `<p>${rawValue.split(/\n+/).map(s => s.trim()).filter(Boolean).join('</p><p>')}</p>`
        : rawValue;

      handleFieldChange(field.key, value);
      matchedLabels.push(field.label);
    });

    setBulkPasteResult({ matchedCount: matchedLabels.length, matchedLabels, lockedLabels, unmatched });
  };

  const handleBulkPasteEvent = (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text');
    applyBulkPaste(text);
  };

  const openJsonEditMode = () => {
    setJsonEditText(JSON.stringify(acfPayload, null, 2));
    setJsonEditError(null);
    setShowJsonEditMode(true);
  };

  const cancelJsonEditMode = () => {
    setShowJsonEditMode(false);
    setJsonEditError(null);
  };

  // Parses the hand-edited JSON and merges it back onto formData. transformToACF is key-identical
  // to formData (no renaming/reshaping), so a direct key-for-key reverse-merge is safe. Every key
  // is filtered through canEditField first so a locked-out user's paste can't smuggle in changes
  // to fields they aren't allowed to touch — matches the same rule the per-field renderer enforces.
  const applyJsonChanges = () => {
    let parsed;
    try {
      parsed = JSON.parse(jsonEditText);
    } catch (e) {
      setJsonEditError(`Invalid JSON: ${e.message}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonEditError('Invalid JSON: expected an object');
      return;
    }

    const schema = effectiveSchemas[activePageType];
    if (!schema) return;

    const fieldsByKey = {};
    schema.sections.forEach(sec => sec.fields.forEach(f => { fieldsByKey[f.key] = f; }));

    const allowed = {};
    const skipped = [];
    Object.keys(parsed).forEach(key => {
      const field = fieldsByKey[key];
      if (!field) return;
      const canEdit = canEditField(field, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument });
      if (canEdit) {
        // The exported JSON holds bullet-format sub-fields (Syllabus "Subjects") as an HTML list,
        // but the editor's Subjects box is plain one-per-line text - convert back so applying
        // unmodified JSON doesn't leave raw <ul><li> tags in the box.
        allowed[key] = field.type === 'REPEATER' && Array.isArray(parsed[key])
          ? parsed[key].map(row => {
              const converted = { ...row };
              field.subfields.forEach(sf => {
                if (sf.outputFormat === 'bullets' && typeof converted[sf.key] === 'string') converted[sf.key] = bulletListHtmlToText(converted[sf.key]);
              });
              return converted;
            })
          : parsed[key];
      } else {
        skipped.push(field.label);
      }
    });

    // The JSON has the university's name but not its id, so a changed name is matched to the list again.
    if (UNIVERSITY_NAME_KEY in allowed && allowed[UNIVERSITY_NAME_KEY] !== (formData[UNIVERSITY_NAME_KEY] || '')) {
      Object.assign(allowed, universityFieldsFor(allowed[UNIVERSITY_NAME_KEY], universities));
    }

    dispatch({ type: ACTIONS.BULK_UPDATE_FIELDS, payload: { fields: allowed } });
    setJsonEditError(null);
    setShowJsonEditMode(false);
    if (skipped.length) {
      toast.error(`Applied changes. Skipped locked field(s): ${skipped.join(', ')}`);
    } else {
      toast.success('Changes applied.');
    }
  };

  const handleDownloadAttempt = () => {
    const result = currentValidation;
    if (!result.isValid) {
      setShowValidationErrors(true);
      toast.error(`${result.errors.length} required field(s) are missing — check the highlighted fields below.`);

      // Auto scroll to first missing field
      setTimeout(() => {
        const firstInvalidKey = Object.keys(result.invalidFields)[0];
        if (firstInvalidKey) {
          const container = document.getElementById(`field-container-${firstInvalidKey}`);
          if (container) {
            container.scrollIntoView({ behavior: 'smooth', block: 'center' });
            // Highlight it temporarily
            container.classList.add('ring-2', 'ring-orange/30');
            setTimeout(() => {
              container.classList.remove('ring-2', 'ring-orange/30');
            }, 3000);
          }
        }
      }, 300);
    } else {
      setShowValidationErrors(false);
      setShowSuccessModal(true);
    }
  };

  const executeDownload = () => {
    const payload = transformToACF(formData, activePageType, publishSchemas[activePageType]);
    const uName = (formData.university_name || 'university').trim().toLowerCase().replace(/\s+/g, '_');
    const pageName = activePageType === PAGE_TYPES.SPECIALIZATION 
      ? (formData.spec_name || 'specialization').trim().toLowerCase().replace(/\s+/g, '_')
      : activePageType === PAGE_TYPES.COURSE
        ? (formData.program_name || 'course').trim().toLowerCase().replace(/\s+/g, '_')
        : 'page';

    const cleanFilename = `${uName}_${pageName}_acf.json`
      .replace(/[^a-zA-Z0-9_.-]/g, '');

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = cleanFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setShowSuccessModal(false);
  };

  // PLACEHOLDER export — the exact "Complete Data" file format is an open product decision the
  // plan explicitly defers; this ships a fuller JSON dump (draft + every generation/evaluation/
  // field-record row for it) via the backend's /full-export route until that format is confirmed.
  const handleDownloadFullExport = async () => {
    if (!activeDraftId || isExportingFullData) return;
    setIsExportingFullData(true);
    try {
      const data = await draftsClient.getFullExport(activeDraftId);
      const uName = (formData.university_name || 'university').trim().toLowerCase().replace(/\s+/g, '_');
      const cleanFilename = `${uName}_complete_data.json`.replace(/[^a-zA-Z0-9_.-]/g, '');

      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = cleanFilename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('Error exporting complete data', e);
    } finally {
      setIsExportingFullData(false);
    }
  };

  // Active schema variables
  const activeSchema = activePageType ? effectiveSchemas[activePageType] : null;
  // Blog / category pages (config/summaryPages.js): written from their uploaded document, edited with
  // their own field editors, and rewritten field by field with Regenerate instead of Generate All.
  const isSummaryPage = isSummaryPageType(activePageType);
  // Who may press Regenerate right now - the same rule the server applies: the owner while the draft
  // is with the intern, the senior during senior review, the admin during admin review.
  const holdsSummaryDraft = isSummaryPage && (draftStatus === 'intern_editing'
    ? (currentUser.role === 'intern' ? isDraftOwner : (!activeDraftMeta || ownerIdOf(activeDraftMeta) === currentUser.id))
    : draftStatus === ({ senior: 'senior_review', admin: 'admin_review' })[currentUser.role]);
  // Excludes fields the current viewer can't act on right now (e.g. an Intern's locked AI fields)
  // from both the top progress bar and the sidebar dots below — otherwise "100%"/"complete" never
  // arrives for an Intern who has genuinely finished everything that's theirs to fill in.
  const isFieldRelevantToViewer = (field) => canEditField(field, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument });
  const progressPercent = activePageType ? calculateProgress(formData, activePageType, isFieldRelevantToViewer, activeSchema) : 0;
  const acfPayload = activePageType ? transformToACF(formData, activePageType, publishSchemas[activePageType]) : null;
  // An Intern isn't asked to fill fields the Admin set to "Senior & Admin only" (the server agrees).
  const validationOptions = { schema: activeSchema, skipField: fieldsOutOfInternReach({ role: currentUser.role, draftStatus }) };
  const currentValidation = activePageType ? validateState(formData, activePageType, validationOptions) : { isValid: true, errors: [], invalidFields: {} };
  // Gates "Generate All AI Fields" — must ignore aiAssist fields (they're required but start
  // blank until generated), unlike currentValidation above which gates the final Download flow.
  const factsValidation = activePageType ? validateFactsOnly(formData, activePageType, validationOptions) : { isValid: true, errors: [], invalidFields: {} };

  // Structured facts handed to the AI: every shown, hand-filled field's current value (see aiFactsOf).
  const aiFacts = aiFactsOf(activeSchema, formData);
  const aiOutputFormat = aiOutputFormatOf;

  // Distinguishes the Intern's very first pass (no aiAssist field has content yet — show
  // "Generate All AI Fields") from a post-revert pass (some aiAssist content already exists,
  // preserved by the Senior's revert — show "Send to Senior" / "Generate Empty Fields" instead).
  const hasAnyAiContent = !!(activeSchema && activeSchema.sections.some(sec =>
    sec.fields.some(f => {
      if (!f.aiAssist) return false;
      const val = formData[f.key];
      return !!val && String(val).trim() !== '' && val !== '<p></p>';
    })
  ));

  return (
    <div className="min-h-screen bg-off flex flex-col antialiased">

      {/* Compact top-right cluster — bell + a single avatar menu, floats over both the home screen
          and form workspace. Replaces a wide pill of five always-visible text links (Notifications,
          Style Review, Activity, Invite, Log out) with one small trigger, since that pill was the
          single biggest source of visual clutter in the header. */}
      <div className="fixed top-3 right-4 z-50 flex items-center gap-2">
        <button
          type="button"
          onClick={openNotificationsPanel}
          className="relative p-2 rounded-full bg-white border border-border shadow-premium text-muted hover:text-navy transition-colors"
          title="Notifications"
        >
          <Bell className="w-4 h-4" />
          {unreadNotificationCount > 0 && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-danger border border-white"></span>
          )}
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowUserMenu(v => !v)}
            className="flex items-center gap-1 bg-white border border-border rounded-full pl-1 pr-1.5 py-1 shadow-premium hover:border-border-strong transition-colors"
            title={currentUser?.name}
          >
            <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
              currentUser?.role === 'admin' ? 'bg-purple-review text-white' :
              currentUser?.role === 'senior' ? 'bg-navy text-white' : 'bg-orange-soft text-orange'
            }`}>
              {currentUser?.role === 'admin' ? <ShieldCheck className="w-3 h-3" /> : currentUser?.name?.charAt(0).toUpperCase()}
            </span>
            <ChevronDown className="w-3 h-3 text-muted" />
          </button>

          {showUserMenu && (
            <div className="absolute top-full right-0 mt-2 w-56 bg-white border border-border rounded-xl shadow-premium-hover text-sm z-50 overflow-hidden py-1.5">
              <div className="px-3.5 py-2 border-b border-border mb-1">
                <p className="font-semibold text-navy text-xs truncate">{currentUser?.name}</p>
                <p className="text-[10px] text-muted uppercase tracking-wide font-medium mt-0.5">
                  {currentUser?.role === 'admin' ? 'Admin' : currentUser?.role === 'senior' ? 'Senior Content Writer' : 'Intern'}
                </p>
              </div>
              {(currentUser?.role === 'senior' || currentUser?.role === 'admin') && (
                <button
                  type="button"
                  onClick={() => { setShowStyleReview(true); setShowUserMenu(false); }}
                  className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
                >
                  Style Review
                </button>
              )}
              {(currentUser?.role === 'senior' || currentUser?.role === 'admin') && (
                <button
                  type="button"
                  onClick={() => { setShowJsonImageGenerator(true); setShowUserMenu(false); }}
                  className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
                >
                  Generate Images
                </button>
              )}
              {currentUser?.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => { setShowFieldSettings(true); setShowUserMenu(false); }}
                  className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
                >
                  Field Settings
                </button>
              )}
              {currentUser?.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => { setShowUniversities(true); setShowUserMenu(false); }}
                  className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
                >
                  Universities
                </button>
              )}
              {currentUser?.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => { setShowChatbotPanel(true); setShowUserMenu(false); }}
                  className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
                >
                  Chatbot Sync
                </button>
              )}
              {currentUser?.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => { setShowPublishingUpdates(true); setShowUserMenu(false); }}
                  className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
                >
                  Publishing Updates
                </button>
              )}
              <button
                type="button"
                onClick={() => { setShowActivity(true); setShowUserMenu(false); }}
                className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
              >
                Activity
              </button>
              <button
                type="button"
                onClick={() => { setShowInvitePanel(true); setShowUserMenu(false); }}
                className="w-full text-left px-3.5 py-2 text-navy hover:bg-off transition-colors"
              >
                Invite
              </button>
              <div className="border-t border-border my-1"></div>
              <button
                type="button"
                onClick={logout}
                className="w-full text-left px-3.5 py-2 text-danger hover:bg-danger-soft transition-colors"
              >
                Log out
              </button>
            </div>
          )}
        </div>

        {showFieldSettings && currentUser?.role === 'admin' && (
          <FieldSettingsPanel
            settings={fieldSettings}
            onSettingsChange={setFieldSettings}
            wordpress={wordpressTargets}
            onWordpressRefresh={refreshWordpressTargets}
            onClose={() => setShowFieldSettings(false)}
          />
        )}
        {showUniversities && currentUser?.role === 'admin' && (
          <UniversitiesPanel universities={universities} onChange={setUniversities} onClose={() => setShowUniversities(false)} />
        )}
        {showSummaryUpload && (
          <SummaryUploadPanel
            onClose={() => setShowSummaryUpload(false)}
            onClosedWhileWorking={() => toast.info('Still writing the summary - the draft will appear in Drafts when it\'s ready.')}
            onCreated={handleSummaryCreated}
          />
        )}
        {showChatbotPanel && currentUser?.role === 'admin' && (
          <ChatbotPanel onClose={() => setShowChatbotPanel(false)} />
        )}
        {showPublishingUpdates && currentUser?.role === 'admin' && (
          <PublishingUpdatesPanel onClose={() => setShowPublishingUpdates(false)} />
        )}
        {showInvitePanel && (
          <InvitePanel role={currentUser?.role} onClose={() => setShowInvitePanel(false)} />
        )}
        {showNotificationsPanel && (
          <NotificationsPanel notifications={notifications} onClose={() => setShowNotificationsPanel(false)} onOpenDraft={openDraftById} onOpenBlog={openBlogById} />
        )}
      </div>

      {showStyleReview && (
        <StyleReviewPanel onClose={() => setShowStyleReview(false)} />
      )}

      {showActivity && (
        <ActivityPanel onClose={() => setShowActivity(false)} onOpenDraft={openDraftById} onOpenBlog={openBlogById} />
      )}

      {showJsonImageGenerator && (
        <StandaloneImageGeneratorPanel onClose={() => setShowJsonImageGenerator(false)} />
      )}

      {showDraftImageGenerator && activeDraftId && (
        <ImageGenerationPanel mode="draft" draftId={activeDraftId} onClose={() => setShowDraftImageGenerator(false)} />
      )}

      {/* CONFIRM MODAL — in-app replacement for window.confirm(), top-level so it's reachable from
          both the home screen (Clear All) and the form workspace (Back to Home). */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-border">
            <h3 className="text-lg font-extrabold text-navy mb-2 uppercase tracking-wide">{confirmModal.title}</h3>
            <p className="text-sm text-muted mb-6">{confirmModal.message}</p>
            <div className="flex gap-3">
              <button
                onClick={() => setConfirmModal(null)}
                className="flex-1 bg-off hover:bg-border text-navy text-xs font-bold py-3 rounded-lg border border-border transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => { confirmModal.onConfirm(); setConfirmModal(null); }}
                className={`flex-1 text-white text-xs font-bold py-3 rounded-lg shadow-md transition-colors ${
                  confirmModal.danger ? 'bg-danger hover:bg-danger-hover' : 'bg-orange hover:bg-orange-hover'
                }`}
              >
                {confirmModal.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 1. AUTO-SAVE BANNER ON HOME SCREEN */}
      {/* Reserves space for the fixed user badge (top-3 right-4) using its measured width, so it
          never sits on top of and blocks clicks on "Continue Editing"/"Dismiss". */}
      {showBanner && latestDraft && !activePageType && (
        <div
          className="bg-navy text-white border-b border-orange/30 pl-6 py-3.5 flex flex-wrap justify-between items-center gap-y-2 shadow-lg transition-all duration-300"
          style={{ paddingRight: userBadgeClearance }}
        >
          <div className="flex items-center gap-3">
            <span className="flex h-3 w-3 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange opacity-75"></span>
              <span className="relative inline-flex rounded-full h-3 w-3 bg-orange"></span>
            </span>
            <div className="text-sm">
              <span className="font-semibold text-orange-hover">Auto-Saved Draft Found:</span> We found your unfinished draft for{' '}
              <strong className="text-white font-semibold">{latestDraft.university_name}</strong> ({SCHEMA_DETAILS[latestDraft.page_type]?.title || latestDraft.page_type}) edited on {parseServerTimestamp(latestDraft.updated_at).toLocaleDateString()} at {parseServerTimestamp(latestDraft.updated_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}.
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            <button
              onClick={() => loadDraft(latestDraft)}
              className="bg-orange hover:bg-orange-hover text-white text-xs font-semibold px-4 py-1.5 rounded transition-all duration-150 shadow-sm"
            >
              Continue Editing
            </button>
            <button
              onClick={() => setShowBanner(false)}
              className="bg-transparent hover:bg-white/10 text-white/80 border border-white/20 text-xs font-semibold px-3 py-1.5 rounded transition-all duration-150"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* RENDER HOME SCREEN — two tabs instead of one long scroll: Create (hero + templates) and
          Drafts (the saved-drafts table). Splitting these is the actual fix for "too much on one
          page" — the old layout stacked marketing-style hero content directly on top of a dense
          data table, which is what read as cluttered. */}
      {!activePageType ? (
        <div className="flex-1 w-full">
          <div className="bg-white border-b border-border px-6" style={{ paddingRight: userBadgeClearance }}>
            <div className="max-w-6xl w-full mx-auto flex items-center gap-1 h-14">
              <button
                type="button"
                onClick={() => setHomeTab('create')}
                className={`flex items-center gap-1.5 h-full px-3 text-xs font-bold uppercase tracking-wide border-b-2 transition-colors ${
                  homeTab === 'create' ? 'text-orange border-orange' : 'text-muted border-transparent hover:text-navy'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                Create
              </button>
              <button
                type="button"
                onClick={() => setHomeTab('drafts')}
                className={`flex items-center gap-1.5 h-full px-3 text-xs font-bold uppercase tracking-wide border-b-2 transition-colors ${
                  homeTab === 'drafts' ? 'text-orange border-orange' : 'text-muted border-transparent hover:text-navy'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Drafts
                {ownDrafts.length > 0 && (
                  <span className="bg-navy-soft text-navy text-[10px] font-bold px-1.5 py-0.5 rounded-full">{ownDrafts.length}</span>
                )}
              </button>
              <button
                type="button"
                id="home-tab-micro-app"
                onClick={() => setHomeTab('parser')}
                className={`flex items-center gap-1.5 h-full px-3 text-xs font-bold uppercase tracking-wide border-b-2 transition-colors ${
                  homeTab === 'parser' ? 'text-orange border-orange' : 'text-muted border-transparent hover:text-navy'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                From Micro App
                {parserDrafts.length > 0 && (
                  <span className="bg-navy-soft text-navy text-[10px] font-bold px-1.5 py-0.5 rounded-full">{parserDrafts.length}</span>
                )}
                {parserWaitingCount > 0 && (
                  <span className="bg-orange text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full" title="In the interns' bucket - no intern has picked them up yet">{parserWaitingCount} new</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => { setOpenBlogId(null); setHomeTab('blogs'); }}
                className={`flex items-center gap-1.5 h-full px-3 text-xs font-bold uppercase tracking-wide border-b-2 transition-colors ${
                  homeTab === 'blogs' ? 'text-orange border-orange' : 'text-muted border-transparent hover:text-navy'
                }`}
              >
                <Newspaper className="w-3.5 h-3.5" />
                Blogs
              </button>
            </div>
          </div>

          {homeTab === 'blogs' ? (
            <BlogsHome user={currentUser} today={globalCostSummary?.today} openBlogId={openBlogId} onOpenBlog={setOpenBlogId} onOpenDraft={openDraftById} />
          ) : homeTab === 'create' ? (
            <div className="relative">
              <div className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-gradient-to-b from-navy/[0.05] via-orange/[0.025] to-transparent -z-10" />

              <div className="max-w-6xl w-full mx-auto px-6 pt-14 pb-20">

                {/* Brand/Hero Section */}
                <div className="text-center mb-14">
                  <div className="relative inline-flex items-center justify-center mb-5">
                    <div className="absolute inset-0 bg-orange/20 blur-2xl rounded-full scale-150"></div>
                    <div className="relative inline-flex items-center justify-center p-3.5 bg-navy text-white rounded-2xl shadow-premium">
                      <Sparkles className="w-8 h-8 text-orange" />
                    </div>
                  </div>
                  <h1 className="text-4xl font-extrabold text-navy tracking-tight mb-3 uppercase">
                    DegreeBaba <span className="text-orange">Content Studio</span>
                  </h1>
                  <p className="text-muted text-sm font-medium max-w-md mx-auto leading-relaxed">
                    WordPress ACF-compliant payload generator for internal content writers. Speed up university catalog deployment.
                  </p>
                  {globalCostSummary && globalCostSummary.generateCalls > 0 && (
                    <div className="inline-flex items-center gap-2 mt-4 px-3.5 py-1.5 rounded-full bg-navy-soft text-navy text-xs font-semibold">
                      <Sparkles className="w-3.5 h-3.5 text-orange" />
                      Total AI cost so far: <span className="font-extrabold">₹{globalCostSummary.totalInr.toFixed(2)}</span>
                      across {globalCostSummary.draftsTouched} draft{globalCostSummary.draftsTouched === 1 ? '' : 's'}
                      {/* Today's spend against the server's daily cap (config.limits.aiDailyBudgetUsd),
                          so the limit is visible before anyone hits it. */}
                      {globalCostSummary.today?.budgetInr != null && (
                        <span className={`ml-1 pl-2 border-l border-navy/15 ${globalCostSummary.today.spentInr >= globalCostSummary.today.budgetInr * 0.8 ? 'text-danger' : 'text-muted'}`}>
                          Today: ₹{globalCostSummary.today.spentInr.toFixed(2)} of ₹{globalCostSummary.today.budgetInr.toFixed(0)} daily limit
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Page Type Cards Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
                  {Object.values(SCHEMA_DETAILS).filter(type => !type.summaryPage).map(type => {
                    const meta = PAGE_TYPE_META[type.id] || {};
                    const Icon = meta.icon || GraduationCap;
                    return (
                      <button
                        key={type.id}
                        onClick={() => startNewForm(type.id)}
                        className="group relative flex flex-col text-left p-6 rounded-2xl bg-white border border-border hover:border-orange/40 transition-all duration-300 shadow-premium hover:shadow-premium-hover hover:-translate-y-0.5 cursor-pointer overflow-hidden"
                      >
                        {/* Visual hover top bar accent */}
                        <div className="absolute top-0 left-0 w-full h-1.5 bg-navy group-hover:bg-orange transition-colors duration-300"></div>

                        <div className="w-11 h-11 rounded-xl bg-navy-soft group-hover:bg-orange-soft flex items-center justify-center mb-4 transition-colors duration-300">
                          <Icon className="w-5 h-5 text-navy group-hover:text-orange transition-colors duration-300" />
                        </div>

                        <span className="text-[11px] font-bold uppercase tracking-wider text-muted mb-1">Create New Template</span>
                        <h3 className="text-lg font-extrabold text-navy group-hover:text-orange transition-colors mb-1.5 uppercase">
                          {type.title}
                        </h3>
                        <p className="text-xs text-muted leading-relaxed mb-4">
                          {meta.description}
                        </p>

                        <div className="mt-auto space-y-2">
                          <div className="flex justify-between items-center text-xs font-medium border-t border-border pt-3">
                            <span className="text-muted">Fields Required</span>
                            <span className="text-navy font-bold">{type.fieldCount}</span>
                          </div>
                          <div className="flex justify-between items-center text-xs font-medium">
                            <span className="text-muted">Est. Fill Time</span>
                            <span className="text-navy font-bold">{type.estimatedTime}</span>
                          </div>
                        </div>

                        <div className="mt-4 flex items-center gap-1.5 text-xs text-orange font-bold uppercase tracking-wide opacity-0 group-hover:opacity-100 transition-opacity">
                          Get Started
                          <ChevronRight className="w-3.5 h-3.5" />
                        </div>
                      </button>
                    );
                  })}
                  {/* Blog posts and category pages start from their Word document, not a blank form. */}
                  <button
                    type="button"
                    id="btn-blog-category-summary"
                    onClick={() => setShowSummaryUpload(true)}
                    className="group relative flex flex-col text-left p-6 rounded-2xl bg-white border border-border hover:border-orange/40 transition-all duration-300 shadow-premium hover:shadow-premium-hover hover:-translate-y-0.5 cursor-pointer overflow-hidden focus:outline-none focus:ring-2 focus:ring-navy/20"
                  >
                    <div className="absolute top-0 left-0 w-full h-1.5 bg-navy group-hover:bg-orange transition-colors duration-300"></div>
                    <div className="w-11 h-11 rounded-xl bg-navy-soft group-hover:bg-orange-soft flex items-center justify-center mb-4 transition-colors duration-300">
                      <Newspaper className="w-5 h-5 text-navy group-hover:text-orange transition-colors duration-300" />
                    </div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted mb-1">Upload a Word File</span>
                    <h3 className="text-lg font-extrabold text-navy group-hover:text-orange transition-colors mb-1.5 uppercase">
                      Blog / Category Summary
                    </h3>
                    <p className="text-xs text-muted leading-relaxed mb-4">
                      A summary, SEO title and meta description written from the page's document - for a blog post or a category page.
                    </p>
                    <div className="mt-auto space-y-2">
                      <div className="flex justify-between items-center text-xs font-medium border-t border-border pt-3">
                        <span className="text-muted">Fields Required</span>
                        <span className="text-navy font-bold">{SCHEMA_DETAILS[PAGE_TYPES.CATEGORY].fieldCount}-{SCHEMA_DETAILS[PAGE_TYPES.BLOG].fieldCount}</span>
                      </div>
                      <div className="flex justify-between items-center text-xs font-medium">
                        <span className="text-muted">Est. Fill Time</span>
                        <span className="text-navy font-bold">~{SCHEMA_DETAILS[PAGE_TYPES.BLOG].estimatedTime}</span>
                      </div>
                    </div>
                    <div className="mt-4 flex items-center gap-1.5 text-xs text-orange font-bold uppercase tracking-wide opacity-0 group-hover:opacity-100 group-focus:opacity-100 transition-opacity">
                      Upload Document
                      <ChevronRight className="w-3.5 h-3.5" />
                    </div>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="max-w-6xl w-full mx-auto px-6 py-10">
              <div className="bg-white border border-border rounded-2xl p-6 shadow-premium">
                {(() => {
                  const isParserTab = homeTab === 'parser';
                  const tabDrafts = isParserTab ? parserDrafts : ownDrafts;
                  const searchQuery = draftsSearch.trim().toLowerCase();
                  const columns = buildDraftColumns({
                    title: getDraftListTitle, isUntitled: isUntitledDraft, isDuplicate: isDuplicateDraft, isRepeated: isRepeatedDraft,
                    ownerId: ownerIdOf, ownerName: ownerNameOf, statusLabels: DRAFT_STATUS_LABELS,
                    pageTypeLabel: (type) => SCHEMA_DETAILS[type]?.title || type, now: new Date(),
                    universityName: (id) => findUniversity(universities, id)?.shortName
                  });
                  // The Status column's dropdown and the status buttons are one filter; the buttons
                  // also offer "Duplicates", which the Status column doesn't.
                  const columnFilterValues = { ...draftColumnFilters, status: STATUS_COLUMN_KEYS.includes(draftsStatusFilter) ? draftsStatusFilter : ALL };
                  const searched = tabDrafts.filter(d => draftMatchesSearch(d, searchQuery));
                  // Each dropdown counts what passes every OTHER filter (and the search), so its numbers
                  // say what choosing that option would show.
                  const optionsFor = (columnId) => columnOptionsWithChoice(
                    tabDrafts, searched.filter(d => matchesOtherColumns(d, columns, columnFilterValues, columnId)),
                    columns.find(c => c.id === columnId), columnFilterValues[columnId]
                  );
                  const draftsForStatusButtons = searched.filter(d => matchesOtherColumns(d, columns, columnFilterValues, 'status'));
                  const anyFilterActive = !!searchQuery || draftsStatusFilter !== 'all' || Object.values(draftColumnFilters).some(v => v !== ALL);
                  const clearAllFilters = () => { setDraftColumnFilters(EMPTY_COLUMN_FILTERS); setDraftsStatusFilter('all'); setDraftsSearch(''); };
                  const setColumnFilter = (columnId) => (picked) => {
                    const value = picked || ALL;
                    if (columnId === 'status') setDraftsStatusFilter(value);
                    else setDraftColumnFilters(prev => ({ ...prev, [columnId]: value }));
                  };
                  const filteredDrafts = draftsForStatusButtons
                    .filter(d => draftMatchesFilter(d, draftsStatusFilter))
                    .sort((a, b) => (needsMyAttention(b) - needsMyAttention(a)) || (new Date(b.updated_at) - new Date(a.updated_at)));

                  // Bulk actions (Senior/Admin) reach only ticked drafts still on screen; ticked ones a
                  // filter has since hidden are left out, and counted so that's visible.
                  const canBulkSelect = ['senior', 'admin'].includes(currentUser.role);
                  const selectedShown = filteredDrafts.filter(d => selectedDraftIds.has(d.id));
                  const selectedHiddenCount = selectedDraftIds.size - selectedShown.length;

                  // Counted over every draft (not the filtered view) so the numbers stay put while
                  // searching: an untitled draft isn't an entry yet, and a repeat isn't a new one.
                  const untitledCount = tabDrafts.filter(isUntitledDraft).length;
                  const duplicateCount = tabDrafts.filter(d => !isUntitledDraft(d) && isDuplicateDraft(d)).length;
                  const uniqueCount = tabDrafts.length - untitledCount - duplicateCount;
                  const statusSummary = searchQuery
                    ? ALL_DRAFT_STATUSES
                        .map(st => [st, filteredDrafts.filter(d => d.status === st).length])
                        .filter(([, c]) => c > 0)
                        .map(([st, c]) => `${c} in ${DRAFT_STATUS_LABELS[st]}`)
                        .join(' · ')
                    : '';
                  return (
                <>
                <div className="flex justify-between items-center mb-4 border-b border-border pb-4">
                  <h2 className="text-lg font-bold text-navy flex items-center gap-2 uppercase tracking-wide">
                    {isParserTab ? <FileText className="w-5 h-5 text-orange" /> : <History className="w-5 h-5 text-orange" />}
                    {isParserTab ? 'From Micro App' : 'Saved Drafts'}
                  </h2>
                  <div className="flex items-center gap-4">
                    {filteredDrafts.length > 0 && !(isParserTab && currentUser.role === 'intern') && (
                      <button
                        onClick={() => deleteShownDrafts(filteredDrafts, anyFilterActive)}
                        disabled={isBulkActing}
                        className="flex items-center gap-1.5 text-xs text-danger font-semibold hover:text-danger-hover disabled:opacity-50 transition-colors"
                        title={anyFilterActive ? 'Deletes only the drafts the current search and filters show' : 'Deletes every draft in this tab'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {anyFilterActive ? `Delete ${filteredDrafts.length} shown` : `Delete all ${filteredDrafts.length}`}
                      </button>
                    )}
                  </div>
                </div>

                <BulkProgress progress={bulkProgress} />
                {canBulkSelect && selectedShown.length + selectedHiddenCount > 0 && (
                  <BulkActionsBar
                    role={currentUser.role}
                    selected={selectedShown}
                    hiddenCount={selectedHiddenCount}
                    titleOf={getDraftListTitle}
                    statusLabels={DRAFT_STATUS_LABELS}
                    loadInterns={loadAssignableInterns}
                    onConfirm={setConfirmModal}
                    onDone={() => { setSelectedDraftIds(new Set()); refreshDraftsList(); }}
                    onClear={() => setSelectedDraftIds(new Set())}
                    onApprove={() => handleBulkApprove(selectedShown.map(d => d.id))}
                    onPublish={() => handleBulkPublish(selectedShown.map(d => d.id))}
                    busy={isBulkActing}
                    track={trackBulk}
                  />
                )}
                {/* Until something is ticked the bulk bar is hidden - say how to bring it up. */}
                {canBulkSelect && !isBulkActing && selectedShown.length + selectedHiddenCount === 0 && filteredDrafts.length > 0 && (
                  <p className="flex items-center gap-1.5 text-xs text-muted mb-3">
                    <ListChecks className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    Tick one or more drafts (or the box in the table header to tick all shown) to see bulk actions -
                    {currentUser.role === 'admin' ? ' move, assign, approve, publish or delete them together.' : ' move, assign or delete them together.'}
                  </p>
                )}

                {/* Status filter — available to all three roles, so an Intern/Senior/Admin can
                    each narrow the list down to just the stage they care about. */}
                {tabDrafts.length > 0 && (
                  <>
                    {/* Search by university, specialization/course title, intern, or status - answers
                        "has this one already been done, and where is it now?" without scrolling. */}
                    <div className="relative mb-3">
                      <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={draftsSearch}
                        onChange={(e) => setDraftsSearch(e.target.value)}
                        placeholder="Search by university, specialization, intern or status..."
                        className="w-full pl-10 pr-9 py-2.5 rounded-lg border border-border bg-white text-navy placeholder:text-muted/60 text-sm focus:outline-none focus:ring-2 focus:ring-navy/15 focus:border-navy"
                      />
                      {draftsSearch && (
                        <button
                          type="button"
                          onClick={() => setDraftsSearch('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-muted hover:text-navy"
                          title="Clear search"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {searchQuery && filteredDrafts.length > 0 && (
                      <p className="text-xs text-navy font-semibold mb-3">
                        {filteredDrafts.length} match{filteredDrafts.length === 1 ? '' : 'es'}: {statusSummary}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3 text-xs">
                      <span className="text-muted"><span className="font-bold text-navy">{uniqueCount}</span> unique</span>
                      <span className={duplicateCount > 0 ? 'text-danger' : 'text-muted'}><span className="font-bold">{duplicateCount}</span> duplicate{duplicateCount === 1 ? '' : 's'}</span>
                      <span className="text-muted"><span className="font-bold text-navy">{untitledCount}</span> untitled</span>
                      <span className="text-muted/70">{tabDrafts.length} drafts total</span>
                      {anyFilterActive && (
                        <span className="ml-auto flex items-center gap-2">
                          <span className="font-semibold text-navy">Showing {filteredDrafts.length} of {tabDrafts.length}</span>
                          <button type="button" onClick={clearAllFilters} className="font-bold text-orange hover:text-orange-hover">
                            Clear filters
                          </button>
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 mb-5">
                      {DRAFT_FILTER_KEYS.map(s => {
                        const count = draftsForStatusButtons.filter(d => draftMatchesFilter(d, s)).length;
                        const active = draftsStatusFilter === s;
                        return (
                          <button
                            key={s}
                            onClick={() => setDraftsStatusFilter(s)}
                            className={`text-xs font-bold px-3 py-1.5 rounded-full transition-all ${
                              active ? 'bg-navy text-white' : 'bg-off text-muted hover:text-navy hover:bg-navy-soft'
                            }`}
                          >
                            {DRAFT_FILTER_LABELS[s]} ({count})
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}

                {tabDrafts.length === 0 ? (
                  <div className="py-16 text-center">
                    <div className="w-12 h-12 rounded-full bg-navy-soft flex items-center justify-center mx-auto mb-3">
                      <History className="w-5 h-5 text-navy/50" />
                    </div>
                    {isParserTab ? (
                      <>
                        <p className="text-sm text-navy font-semibold">Nothing sent from the micro app yet</p>
                        <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
                          Pages sent with "Send to Content Studio" in the micro app land here, in the interns' bucket with their Word document attached. Any intern can pick one up: the first to save a change gets it.
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-sm text-navy font-semibold">No saved drafts yet</p>
                        <button
                          onClick={() => setHomeTab('create')}
                          className="text-xs text-orange font-bold uppercase tracking-wide mt-2 hover:text-orange-hover"
                        >
                          Pick a template to start writing →
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <div className={`overflow-x-auto transition-opacity ${isBulkActing ? 'opacity-50 pointer-events-none' : ''}`} aria-busy={isBulkActing}>
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-border text-xs text-muted font-semibold uppercase tracking-wider">
                          {canBulkSelect && (
                            <th className="py-3 px-4 w-8">
                              <input
                                type="checkbox"
                                checked={filteredDrafts.length > 0 && selectedShown.length === filteredDrafts.length}
                                onChange={() => toggleSelectAllDrafts(filteredDrafts)}
                                className="rounded border-border-strong cursor-pointer"
                                title="Select all"
                              />
                            </th>
                          )}
                          {DRAFT_TABLE_COLUMNS.map(col => (
                            <th key={col.id} className="py-3 px-4 align-top">
                              <ColumnFilter
                                label={col.label}
                                allLabel={col.allLabel}
                                value={columnFilterValues[col.id]}
                                options={optionsFor(col.id)}
                                onChange={setColumnFilter(col.id)}
                              />
                            </th>
                          ))}
                          <th className="py-3 px-4 text-right align-top">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {/* Nothing matches: the row sits inside the table so its column dropdowns stay
                            on screen and one of them can be changed, rather than starting over. */}
                        {filteredDrafts.length === 0 && (
                          <tr>
                            <td colSpan={DRAFT_TABLE_COLUMNS.length + (currentUser.role === 'admin' ? 2 : 1)} className="py-12 text-center">
                              {searchQuery ? (
                                <>
                                  <p className="text-sm text-navy font-semibold">No draft found for "{draftsSearch.trim()}"</p>
                                  <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
                                    Nothing with that name exists yet{draftsStatusFilter !== 'all' ? ' under this filter' : ''} - it hasn't been started, so it still needs editing.
                                  </p>
                                  <button
                                    onClick={clearAllFilters}
                                    className="text-xs text-orange font-bold uppercase tracking-wide mt-3 hover:text-orange-hover"
                                  >
                                    {anyFilterActive && (draftsStatusFilter !== 'all' || Object.values(draftColumnFilters).some(v => v !== ALL)) ? 'Clear search and filters →' : 'Clear search →'}
                                  </button>
                                </>
                              ) : (
                                <>
                                  <p className="text-sm text-navy font-semibold">No drafts in this view</p>
                                  <button
                                    onClick={clearAllFilters}
                                    className="text-xs text-orange font-bold uppercase tracking-wide mt-2 hover:text-orange-hover"
                                  >
                                    Clear filters →
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        )}
                        {filteredDrafts.map(draft => (
                          <tr
                            key={draft.id}
                            onClick={() => loadDraft(draft)}
                            className={`hover:bg-off cursor-pointer transition-colors group ${needsMyAttention(draft) ? 'bg-orange-soft/40' : ''}`}
                          >
                            {canBulkSelect && (
                              <td className="py-4 px-4" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={selectedDraftIds.has(draft.id)}
                                  onChange={(e) => toggleDraftSelected(draft.id, e)}
                                  className="rounded border-border-strong cursor-pointer"
                                />
                              </td>
                            )}
                            <td className="py-4 px-4 font-bold text-navy">
                              <span className="flex items-center gap-1.5">
                                {needsMyAttention(draft) && <Flame className="w-3.5 h-3.5 text-orange shrink-0" title="Bounced back — needs attention" />}
                                {draft.university_name}
                              </span>
                              {hasUniversity(draft.page_type) && isUniversityUnmatched(draft) && (
                                <span className="block text-[10px] font-semibold text-orange mt-0.5" title="This name isn't matched to the university list yet - open the page and pick the right one">
                                  Not matched to the list
                                </span>
                              )}
                            </td>
                            <td className="py-4 px-4">
                              <span className="inline-block bg-navy-soft text-[10px] font-bold uppercase tracking-wider text-navy px-2 py-0.5 rounded-full">
                                {SCHEMA_DETAILS[draft.page_type]?.title || draft.page_type}
                              </span>
                            </td>
                            <td className="py-4 px-4 font-medium text-muted">
                              {getDraftListTitle(draft)}
                              {draft.source === 'parser' && draft.source_filename && (
                                <span className="flex items-center gap-1 text-[10px] text-muted/80 mt-0.5" title="The Word document it was imported from">
                                  <FileText className="w-2.5 h-2.5 shrink-0" />
                                  {draft.source_filename}
                                </span>
                              )}
                            </td>
                            <td className="py-4 px-4" onClick={(e) => e.stopPropagation()}>
                              {currentUser.role === 'intern' || draft.status === 'approved' ? (
                                <span className="block text-xs font-bold text-navy">{ownerNameOf(draft)}</span>
                              ) : (
                                <AssignInternMenu
                                  ownerName={ownerNameOf(draft)}
                                  ownerUserId={ownerIdOf(draft)}
                                  isAssigned={!!draft.assigned_to_user_id}
                                  loadInterns={loadAssignableInterns}
                                  onAssign={(userId, name) => handleAssignDraft(draft.id, userId, name)}
                                />
                              )}
                              {draft.assigned_to_user_id && draft.assigned_to_user_id !== draft.created_by_user_id && (
                                <span className="block text-[10px] text-muted mt-0.5">Created by {draft.created_by_name}</span>
                              )}
                              {draft.submitted_by_name && !sentInByMicroApp(draft) && (
                                <span className="block text-[10px] text-muted mt-0.5">Submitted by {draft.submitted_by_name}</span>
                              )}
                            </td>
                            <td className="py-4 px-4">
                              {isUntitledDraft(draft) ? (
                                <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-off text-muted" title="No title entered yet - not counted as an entry">Untitled</span>
                              ) : isDuplicateDraft(draft) ? (
                                <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-danger-soft text-danger" title="Another, earlier draft already covers this university + title">Duplicate</span>
                              ) : isRepeatedDraft(draft) ? (
                                <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-orange-soft text-orange" title="Earliest draft - later drafts repeat this one">Original · repeated ×{draft.dup_total - 1}</span>
                              ) : (
                                <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-green-soft text-green-success">Unique</span>
                              )}
                            </td>
                            <td className="py-4 px-4">
                              {currentUser.role === 'admin' ? (
                                (() => {
                                  const otherStatuses = ALL_DRAFT_STATUSES.filter(s => s !== draft.status);
                                  return (
                                    <div className="relative inline-block" data-status-chip-root onClick={(e) => e.stopPropagation()}>
                                      <button
                                        type="button"
                                        onClick={() => setStatusChipOpenFor(statusChipOpenFor === draft.id ? null : draft.id)}
                                        title="Change status"
                                        className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full transition-all cursor-pointer hover:brightness-95 ${DRAFT_STATUS_TABLE_STYLES[draft.status] || DRAFT_STATUS_TABLE_STYLES.intern_editing}`}
                                      >
                                        {DRAFT_STATUS_LABELS[draft.status] || DRAFT_STATUS_LABELS.intern_editing}
                                        <ChevronDown className="w-2.5 h-2.5" />
                                      </button>
                                      {statusChipOpenFor === draft.id && (
                                        <div className="absolute top-full left-0 mt-1 bg-white border border-border rounded-lg shadow-premium-hover z-20 overflow-hidden min-w-[150px]">
                                          {otherStatuses.map(s => (
                                            <button
                                              key={s}
                                              type="button"
                                              onClick={(e) => handleAdminSetStatus(draft.id, s, e)}
                                              className="block w-full text-left px-3 py-2 text-xs font-semibold text-navy hover:bg-off transition-colors"
                                            >
                                              {DRAFT_STATUS_LABELS[s]}
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()
                              ) : (
                                <span className={`inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${DRAFT_STATUS_TABLE_STYLES[draft.status] || DRAFT_STATUS_TABLE_STYLES.intern_editing}`}>
                                  {DRAFT_STATUS_LABELS[draft.status] || DRAFT_STATUS_LABELS.intern_editing}
                                </span>
                              )}
                              {draft.prioritized_at && (
                                <span className="ml-1.5 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-orange-soft text-orange" title="Bounced back to this stage for fixes">
                                  <CornerDownRight className="w-2.5 h-2.5" />
                                  Sent back
                                </span>
                              )}
                              {draft.wordpress_url && (
                                <a
                                  href={draft.wordpress_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="ml-1.5 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-green-soft text-green-success hover:brightness-95"
                                >
                                  <Globe className="w-2.5 h-2.5" />
                                  Live
                                </a>
                              )}
                            </td>
                            <td className="py-4 px-4 text-xs text-muted">
                              {parseServerTimestamp(draft.updated_at).toLocaleDateString()} at{' '}
                              {parseServerTimestamp(draft.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              {draft.last_edited_by_name && (
                                <span className="block text-[10px] text-muted/80 mt-0.5">by {draft.last_edited_by_name}</span>
                              )}
                            </td>
                            <td className="py-4 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="flex justify-end gap-2">
                                {currentUser.role === 'intern' && !internMayEdit(draft, currentUser.id) ? (
                                  <button
                                    onClick={() => loadDraft(draft)}
                                    className="flex items-center gap-1 text-xs bg-off text-muted hover:text-navy font-semibold px-3 py-1.5 rounded transition-all"
                                    title={`Assigned to ${ownerNameOf(draft)} - view only`}
                                  >
                                    <Lock className="w-3 h-3" />
                                    View
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      onClick={() => loadDraft(draft)}
                                      className="text-xs bg-navy text-white hover:bg-navy-hover font-semibold px-3 py-1.5 rounded transition-all"
                                    >
                                      Continue
                                    </button>
                                    {/* An intern deletes only drafts they made themselves (the server's rule) - not a
                                        page from the micro app or one a Senior handed them. */}
                                    {(currentUser.role !== 'intern' || draft.created_by_user_id === currentUser.id) && (
                                      <button
                                        onClick={(e) => deleteDraft(draft.id, e)}
                                        className="text-danger hover:text-danger-hover hover:bg-danger-soft p-1.5 rounded transition-colors"
                                        title="Delete Draft"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                </>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
      ) : (

        /* SCREEN 2 — FORM VIEW */
        <div className="flex-1 flex flex-col">
          
          {/* Sticky Header Top Bar */}
          {/* Reserves space for the fixed user badge (top-3 right-4, z-50) using its measured
              width, so it never overlaps "Preview JSON"/"Download JSON" and eats their clicks. */}
          <header className="sticky top-0 z-30 bg-gradient-to-b from-navy to-navy-deep text-white border-b border-white/5 shadow-md px-6 py-3.5 flex flex-col gap-2">
            <div className="flex flex-wrap justify-between items-center gap-y-2" style={{ paddingRight: userBadgeClearance }}>
              <div className="flex items-center gap-3">
                <button
                  onClick={resetToHome}
                  className="p-1.5 hover:bg-white/10 rounded-lg transition-colors border border-white/10"
                  title="Back to Home"
                >
                  <ArrowLeft className="w-4 h-4 text-white" />
                </button>
                <div className="flex flex-col">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-extrabold tracking-tight truncate max-w-sm">
                      {getPageDisplayName()}
                    </h2>
                    <span className="bg-orange text-[9px] font-bold tracking-widest uppercase px-2 py-0.5 rounded text-white shrink-0">
                      {SCHEMA_DETAILS[activePageType]?.title || activePageType}
                    </span>
                  </div>
                  {/* Auto save indicator */}
                  <div className="text-[10px] text-muted flex items-center gap-1.5 mt-0.5">
                    {saveIndicator === 'saving' ? (
                      <span className="flex items-center gap-1 text-orange">
                        <span className="animate-spin h-2 w-2 border-2 border-orange border-t-transparent rounded-full"></span>
                        Saving draft changes...
                      </span>
                    ) : saveIndicator === 'saved' ? (
                      <span className="flex items-center gap-1 text-green-success font-medium animate-pulse">
                        <Check className="w-3 h-3" />
                        Draft Saved
                      </span>
                    ) : lastSavedTime ? (
                      <span className="text-gray-400">Auto-saved at {lastSavedTime}</span>
                    ) : (
                      <span className="text-gray-400">Draft unsaved</span>
                    )}
                  </div>
                  {activeDraftMeta && (
                    <div className="text-[10px] text-gray-300 mt-0.5 flex items-center gap-x-2 flex-wrap">
                      <span className="inline-flex items-center gap-1">
                        Intern:
                        {currentUser.role === 'intern' || draftStatus === 'approved' ? (
                          <span className="font-bold text-white">{ownerNameOf(activeDraftMeta)}</span>
                        ) : (
                          <AssignInternMenu
                            variant="header"
                            ownerName={ownerNameOf(activeDraftMeta)}
                            ownerUserId={ownerIdOf(activeDraftMeta)}
                            isAssigned={!!activeDraftMeta.assigned_to_user_id}
                            loadInterns={loadAssignableInterns}
                            onAssign={(userId, name) => handleAssignDraft(activeDraftMeta.id, userId, name)}
                          />
                        )}
                      </span>
                      {activeDraftMeta.submitted_by_name && !sentInByMicroApp(activeDraftMeta) && (
                        <span>· Submitted by <span className="font-bold text-white">{activeDraftMeta.submitted_by_name}</span></span>
                      )}
                      {activeDraftMeta.last_edited_by_name && (
                        <span>· Last edited by <span className="font-bold text-white">{activeDraftMeta.last_edited_by_name}</span></span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => { setBulkPasteResult(null); setShowBulkPasteModal(true); }}
                  disabled={!isDraftOwner}
                  title={!isDraftOwner ? 'View only - this draft is assigned to another intern' : undefined}
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed font-bold text-xs rounded transition-all text-white"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  Paste Data
                </button>
                <button
                  type="button"
                  onClick={() => saveDraftToStorage(false)}
                  disabled={!isDraftOwner}
                  title={!isDraftOwner ? 'View only - this draft is assigned to another intern' : undefined}
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed font-bold text-xs rounded transition-all text-white"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Draft
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPreviewModal(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 font-bold text-xs rounded transition-all text-white"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Preview JSON
                </button>
                <button
                  type="button"
                  onClick={handleDownloadAttempt}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-orange hover:bg-orange-hover font-bold text-xs rounded text-white transition-all shadow-md active:scale-95 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download JSON
                </button>
                {draftStatus === 'approved' && (
                  <button
                    type="button"
                    onClick={handleDownloadFullExport}
                    disabled={isExportingFullData}
                    className="flex items-center gap-1.5 px-4 py-1.5 border border-white/20 hover:bg-white/10 disabled:opacity-50 font-bold text-xs rounded text-white transition-all"
                    title="Placeholder export format — exact shape TBD"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {isExportingFullData ? 'Exporting…' : 'Download Complete Data as a File'}
                  </button>
                )}
              </div>
            </div>

            {/* Progress Bar Row */}
            <div className="flex items-center gap-3 mt-1.5 border-t border-white/5 pt-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-300 w-32 shrink-0">
                Required Fields Filled:
              </span>
              <div className="flex-1 h-2 bg-white/10 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-orange to-orange-hover transition-all duration-500 rounded-full"
                  style={{ width: `${progressPercent}%` }}
                ></div>
              </div>
              <span className="text-xs font-bold text-orange shrink-0 w-8 text-right">
                {progressPercent}%
              </span>
            </div>

            {/* Reviewer Workflow Row */}
            <div className="flex items-center justify-between gap-3 mt-1 border-t border-white/5 pt-2">
              <div className="flex items-center gap-2">
                <span className={`flex items-center gap-1.5 text-[9px] font-bold tracking-widest uppercase px-2.5 py-1 rounded-full ${(DRAFT_STATUS_HEADER_STYLES[draftStatus] || DRAFT_STATUS_HEADER_STYLES.intern_editing).badge}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${(DRAFT_STATUS_HEADER_STYLES[draftStatus] || DRAFT_STATUS_HEADER_STYLES.intern_editing).dot}`} />
                  {DRAFT_STATUS_LABELS[draftStatus] || DRAFT_STATUS_LABELS.intern_editing}
                </span>
                {isPrioritized && (
                  <span className="flex items-center gap-1 text-[9px] font-bold tracking-widest uppercase px-2 py-1 rounded-full bg-orange/15 text-orange">
                    <Flame className="w-2.5 h-2.5" />
                    Priority
                  </span>
                )}
                {costSummary && costSummary.generateCalls > 0 && (
                  <span className="text-[10px] text-gray-300 font-medium">
                    Cost on this page: ₹{costSummary.totalInr.toFixed(2)} across {costSummary.generateCalls} generate + {costSummary.evaluateCalls} evaluate calls
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {draftStatus === 'intern_editing' && isDraftOwner && !hasAnyAiContent && !isSummaryPage && (
                  <>
                    {pricingEstimate && (
                      <span className="text-[10px] text-gray-300 font-medium">
                        Estimated cost: ~₹{pricingEstimate.estimatedInr.toFixed(2)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleGenerateAllFields(false)}
                      disabled={!factsValidation.isValid || isGenerating}
                      className="flex items-center gap-1.5 px-4 py-1.5 bg-orange hover:bg-orange-hover disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed font-bold text-xs rounded text-white transition-all shadow-md active:scale-95"
                      title={!factsValidation.isValid ? factsValidation.errors.join('\n') : ''}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {isGenerating ? 'Generating…' : 'Generate All AI Fields'}
                    </button>
                  </>
                )}
                {/* Names exactly which non-AI facts are still incomplete — without this, a generic
                    "fill required fields" message reads as if the (locked) AI fields are blocking
                    the button, when in practice it's usually an under-filled repeater (e.g. only 1
                    of 2 required Highlights rows) that the Intern can and must still fill in. */}
                {draftStatus === 'intern_editing' && isDraftOwner && !hasAnyAiContent && !isSummaryPage && !factsValidation.isValid && (
                  <span className="text-[10px] text-gray-300 font-medium max-w-xs truncate" title={factsValidation.errors.join('\n')}>
                    Missing: {factsValidation.errors.join(' · ')}
                  </span>
                )}

                {draftStatus === 'intern_editing' && isDraftOwner && (hasAnyAiContent || isSummaryPage) && (
                  <>
                    {!isSummaryPage && (
                      <button
                        type="button"
                        onClick={() => handleGenerateAllFields(true)}
                        disabled={isGenerating}
                        className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 disabled:opacity-50 font-bold text-xs rounded transition-all text-white"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {isGenerating ? 'Generating…' : 'Generate Empty Fields'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openNoteModal('send-to-senior')}
                      disabled={!currentValidation.isValid}
                      title={!currentValidation.isValid ? 'Some required fields (facts or AI-generated) are still missing' : ''}
                      className="flex items-center gap-1.5 px-4 py-1.5 bg-orange hover:bg-orange-hover disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed font-bold text-xs rounded text-white transition-all shadow-md active:scale-95"
                    >
                      Send to Senior
                    </button>
                    {/* Says what's holding "Send to Senior" back - a greyed-out button alone reads as
                        "I'm not allowed to", when it's usually one required field still empty. */}
                    {!currentValidation.isValid && (
                      <span className="text-[10px] text-gray-300 font-medium max-w-xs truncate" title={currentValidation.errors.join('\n')}>
                        Fill first: {currentValidation.errors.join(' · ')}
                      </span>
                    )}
                  </>
                )}

                {(currentUser.role === 'senior' || currentUser.role === 'admin') && !isSummaryPage && (
                  <button
                    type="button"
                    onClick={handleToggleAllowInternAiEdit}
                    disabled={isTogglingAllowAiEdit}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded disabled:opacity-50 font-bold text-xs transition-all ${
                      allowInternAiEdit
                        ? 'bg-orange/20 border border-orange/40 text-orange-hover hover:bg-orange/25'
                        : 'border border-white/20 text-white hover:bg-white/10'
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${allowInternAiEdit ? 'bg-orange' : 'bg-white/30'}`} />
                    {allowInternAiEdit ? 'Intern AI Edit: On' : 'Intern AI Edit: Off'}
                  </button>
                )}

                {/* Marketing images become relevant once Senior has sent the page on to Admin —
                    not during intern_editing/senior_review, when facts/content can still change
                    underneath them. Available to both Senior and Admin from that point on
                    (admin_review through approved), matching this app's existing "Senior and
                    Admin both always have full access" permission model elsewhere. University
                    pages don't generate images at all. */}
                {(currentUser.role === 'senior' || currentUser.role === 'admin') &&
                  activePageType !== PAGE_TYPES.UNIVERSITY && !isSummaryPage &&
                  (draftStatus === 'admin_review' || draftStatus === 'approved') && (
                  <button
                    type="button"
                    onClick={() => setShowDraftImageGenerator(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 font-bold text-xs rounded transition-all text-white"
                  >
                    <Images className="w-3.5 h-3.5" />
                    Generate Images
                  </button>
                )}

                {/* Senior reviewing: bounce facts/content problems back to the Intern, or pass a
                    clean draft on to the Admin for final approval + publish. */}
                {currentUser.role === 'senior' && draftStatus === 'senior_review' && (
                  <>
                    <button
                      type="button"
                      onClick={() => openNoteModal('revert-to-intern')}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 font-bold text-xs rounded transition-all text-white"
                    >
                      Revert to Intern
                    </button>
                    <button
                      type="button"
                      onClick={() => openNoteModal('send-to-admin')}
                      disabled={!currentValidation.isValid}
                      title={!currentValidation.isValid ? 'Some required fields (facts or AI-generated) are still missing' : ''}
                      className="flex items-center gap-1.5 px-4 py-1.5 bg-orange hover:bg-orange-hover disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed font-bold text-xs rounded text-white transition-all shadow-md active:scale-95"
                    >
                      Send to Admin
                    </button>
                  </>
                )}

                {/* Admin reviewing: full control — bounce to either earlier role with notes, or
                    approve outright (WordPress publish is a separate deliberate action, not
                    bundled into approve — see the "Publish to WordPress" button once approved). */}
                {currentUser.role === 'admin' && draftStatus === 'admin_review' && (
                  <>
                    <button
                      type="button"
                      onClick={() => openNoteModal('revert-to-intern')}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 font-bold text-xs rounded transition-all text-white"
                    >
                      Revert to Intern
                    </button>
                    <button
                      type="button"
                      onClick={() => openNoteModal('revert-to-senior')}
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 font-bold text-xs rounded transition-all text-white"
                    >
                      Revert to Senior
                    </button>
                    <button
                      type="button"
                      onClick={handleApproveDraft}
                      disabled={!currentValidation.isValid}
                      title={!currentValidation.isValid ? 'Some required fields (facts or AI-generated) are still missing' : ''}
                      className="flex items-center gap-1.5 px-4 py-1.5 bg-green-success hover:brightness-110 disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed font-bold text-xs rounded text-white transition-all shadow-md active:scale-95"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Approve
                    </button>
                  </>
                )}

                {currentUser.role === 'admin' && draftStatus === 'approved' && (
                  <>
                    <button
                      type="button"
                      onClick={handleReopenDraft}
                      title="Move this draft back to Admin Review to make corrections"
                      className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 font-bold text-xs rounded transition-all text-white"
                    >
                      Reopen for Corrections
                    </button>
                    {wordpressUrl ? (
                      <>
                        <button
                          type="button"
                          onClick={handleRepublishToWordPress}
                          disabled={isPublishing}
                          title="Send this draft to WordPress again - updates the live page, or creates a new one if it was deleted there"
                          className="flex items-center gap-1.5 px-3 py-1.5 border border-white/20 hover:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed font-bold text-xs rounded transition-all text-white"
                        >
                          <RotateCw className={`w-3.5 h-3.5 ${isPublishing ? 'animate-spin' : ''}`} />
                          {isPublishing ? 'Publishing…' : 'Re-publish'}
                        </button>
                        <a
                          href={wordpressUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 px-4 py-1.5 bg-green-success hover:brightness-110 font-bold text-xs rounded text-white transition-all shadow-md"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          View Live
                        </a>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={handlePublishToWordPress}
                        disabled={isPublishing}
                        title="Send this draft's JSON to WordPress via the REST API and publish it live"
                        className="flex items-center gap-1.5 px-4 py-1.5 bg-orange hover:bg-orange-hover disabled:bg-white/10 disabled:text-gray-400 disabled:cursor-not-allowed font-bold text-xs rounded text-white transition-all shadow-md active:scale-95"
                      >
                        <Globe className="w-3.5 h-3.5" />
                        {isPublishing ? 'Publishing…' : 'Publish to WordPress'}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </header>

          {!isDraftOwner && (
            <div className="bg-orange-soft border-b border-orange/20 px-6 py-3 flex gap-3 text-sm text-navy">
              <Lock className="w-4 h-4 text-orange shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-orange uppercase tracking-wide text-[10px]">View only</span>
                <p className="text-xs text-navy/80 mt-0.5">
                  This {(SCHEMA_DETAILS[activePageType]?.title || 'page').toLowerCase()} is assigned to {(activeDraftMeta && ownerNameOf(activeDraftMeta)) || 'another intern'} - only they can edit it. You can read it, but your changes won't be saved.
                </p>
              </div>
            </div>
          )}

          {/* The Word document a draft was made from - one the document parser handed over, or one
              uploaded for a blog / category summary - kept with the draft to work from. */}
          {activeDraftMeta?.has_source_document && (
            <div className="mx-6 mt-3 flex items-center gap-3 rounded-lg border border-navy/10 bg-white px-4 py-2.5 text-sm" id="source-document-bar">
              <FileText className="w-4 h-4 text-navy/60 shrink-0" />
              <span className="text-navy/80 truncate">
                {activeDraftMeta.source === 'parser'
                  ? <>Imported from <span className="font-semibold text-navy">{activeDraftMeta.source_filename}</span> - check the fields against it and fill what is missing.</>
                  : <>Written from <span className="font-semibold text-navy">{activeDraftMeta.source_filename || 'the uploaded document'}</span> - check the summary and SEO fields against it.</>}
              </span>
              <a
                href={`/api/drafts/${activeDraftMeta.id}/source-document`}
                download={activeDraftMeta.source_filename || 'document.docx'}
                className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy/90 shrink-0"
                id="btn-download-source-document"
              >
                <Download className="w-3.5 h-3.5" /> Original document
              </a>
            </div>
          )}

          {/* Every note left on this page at a hand-off - not just the latest one sent to the viewer,
              so a reviewer still sees their own "sent back" remarks when the page returns to them. */}
          <RemarksPanel key={activeDraftId} remarks={draftRemarks.draftId === activeDraftId ? draftRemarks.remarks : []} />

          {/* Form Workspace Container */}
          <div className="flex-1 flex overflow-hidden">
            
            {/* COLUMN 1: LEFT SIDEBAR (STICKY SECTION NAV) */}
            <aside className="w-[260px] bg-white border-r border-border flex flex-col shrink-0 overflow-y-auto no-scrollbar shadow-sm">
              <div className="p-4 border-b border-border bg-off/50">
                <h3 className="text-xs font-bold text-navy uppercase tracking-wider">Form Sections</h3>
              </div>
              <nav className="flex-1 p-2.5 space-y-0.5">
                {activeSchema.sections.map((sec, index) => {
                  const status = getSectionStatus(formData, sec, isFieldRelevantToViewer);
                  const hasErrors = showValidationErrors && sec.fields.some(f => currentValidation.invalidFields[f.key]);
                  const isActive = activeSectionId === sec.id;

                  let statusIndicator;
                  if (hasErrors) {
                    statusIndicator = <AlertCircle className="w-4 h-4 text-danger shrink-0" title="Required fields incomplete" />;
                  } else if (status === 'complete') {
                    statusIndicator = <CheckCircle className="w-4 h-4 text-green-success shrink-0" />;
                  } else if (status === 'partial') {
                    statusIndicator = <span className="w-3.5 h-3.5 rounded-full border-2 border-orange bg-orange/25 shrink-0" title="Partially filled"></span>;
                  } else {
                    statusIndicator = <span className="w-3.5 h-3.5 rounded-full border-2 border-border-strong shrink-0" title="Empty"></span>;
                  }

                  return (
                    <button
                      key={sec.id}
                      onClick={() => scrollToSection(sec.id)}
                      className={`w-full flex items-center justify-between text-left px-2.5 py-2.5 rounded-lg text-xs font-semibold transition-all border-l-2 ${
                        hasErrors
                          ? 'text-danger bg-danger-soft hover:bg-danger-soft border-danger'
                          : isActive
                            ? 'text-orange bg-orange-soft/60 border-orange'
                            : 'text-navy hover:bg-off border-transparent'
                      }`}
                    >
                      <span className="truncate pr-2 flex items-center gap-2">
                        <span className="text-muted/60 font-mono text-[10px] shrink-0">{(index + 1).toString().padStart(2, '0')}</span>
                        {sec.title}
                      </span>
                      {statusIndicator}
                    </button>
                  );
                })}
              </nav>
            </aside>

            {/* COLUMN 2: CENTER (SCROLLABLE FORM CARDS) */}
            <main ref={mainRef} className="flex-1 bg-off p-6 overflow-y-auto space-y-5">

              {showValidationErrors && !currentValidation.isValid && (
                <div className="bg-danger-soft border border-danger/20 rounded-xl p-4 flex gap-3 text-sm text-danger">
                  <AlertCircle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-bold uppercase tracking-wider text-xs text-danger mb-1">Validation errors found</h4>
                    <p className="text-xs text-danger font-medium">
                      Form is incomplete. We highlighted the missing required fields below. Fix them to enable downloading the payload.
                    </p>
                  </div>
                </div>
              )}

              {activeSchema.sections.map(sec => {
                const isCollapsed = !expandedSections[sec.id];
                const IconComponent = getIcon(sec.icon);

                // Check if any field in this section has validation error
                const secHasErrors = showValidationErrors && sec.fields.some(f => currentValidation.invalidFields[f.key]);
                const requiredFields = sec.fields.filter(f => f.required);
                const isRequiredBadge = requiredFields.length > 0;

                const renderField = (field) => {
                  const isInvalid = showValidationErrors && currentValidation.invalidFields[field.key];
                  const value = formData[field.key];
                  const key = field.key;
                  const locked = !canEditField(field, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument });
                  const lockReason = locked ? getLockReason(field, { role: currentUser.role, draftStatus, allowInternAiEdit, isDraftOwner, fromDocument }) : null;

                  if (isSummaryPage && ['complete_page_summary', 'seo_title', 'meta_description', 'reading_time'].includes(key)) {
                    const regenerate = !locked && holdsSummaryDraft && SUMMARY_AI_FIELDS.includes(key) && activeDraftMeta?.has_source_document !== false
                      ? { onClick: () => regenerateSummaryField(key, field.label), busy: regeneratingField === key }
                      : null;
                    const common = { field, value, onChange: (val) => handleFieldChange(key, val), disabled: locked, lockReason, error: isInvalid ? `${field.label} is required` : null };
                    return (
                      <div key={key} id={`field-container-${key}`}>
                        {key === 'complete_page_summary' && <SummaryField {...common} regenerate={regenerate} pasteFieldNames={pasteFieldNames} />}
                        {key === 'seo_title' && <SeoField {...common} regenerate={regenerate} />}
                        {key === 'meta_description' && (
                          <>
                            <SeoField {...common} regenerate={regenerate} multiline />
                            <div className="mt-4"><SerpPreview pageType={activePageType} title={formData.seo_title} description={formData.meta_description} /></div>
                          </>
                        )}
                        {key === 'reading_time' && <ReadingTimeField {...common} />}
                        <FieldTags
                          className="mt-1.5"
                          target={wordpressTargets?.targets?.[activePageType]?.[key]}
                          checkedLive={!!wordpressTargets?.checkedLive?.[activePageType]}
                          aiGenerated={!!field.aiAssist}
                        />
                      </div>
                    );
                  }

                  return (
                    <div key={key} id={`field-container-${key}`}>
                      {field.type === 'TEXT_INPUT' && (
                        <TextInput
                          label={field.label}
                          fieldKey={key}
                          pasteFieldNames={pasteFieldNames}
                          placeholder={field.placeholder}
                          required={field.required}
                          value={value}
                          onChange={(val) => handleFieldChange(key, val)}
                          error={isInvalid ? `${field.label} is required` : null}
                          disabled={locked}
                          labelSuffix={lockReason}
                        />
                      )}

                      {field.type === 'TEXTAREA' && (
                        <TextArea
                          label={field.label}
                          fieldKey={key}
                          pasteFieldNames={pasteFieldNames}
                          placeholder={field.placeholder}
                          required={field.required}
                          rows={field.rows}
                          value={value}
                          onChange={(val) => handleFieldChange(key, val)}
                          error={isInvalid ? `${field.label} is required` : null}
                          disabled={locked}
                          labelSuffix={lockReason}
                        />
                      )}

                      {field.type === 'UNIVERSITY' && (
                        <UniversityPicker
                          label={field.label}
                          fieldKey={key}
                          pasteFieldNames={pasteFieldNames}
                          placeholder={field.placeholder}
                          required={field.required}
                          value={value}
                          universityId={universityIdOf(formData)}
                          universities={universities}
                          loadFailed={universitiesFailed}
                          onPick={handleUniversityPick}
                          error={isInvalid ? (value ? `Pick the ${field.label} from the list` : `${field.label} is required`) : null}
                          disabled={locked}
                          labelSuffix={lockReason}
                        />
                      )}

                      {field.type === 'SEARCHABLE_SELECT' && (
                        <SearchableSelect
                          label={field.label}
                          fieldKey={key}
                          placeholder={field.placeholder}
                          required={field.required}
                          value={value}
                          options={getSearchableSelectOptions(field, formData, directoryOptions)}
                          onChange={(val) => handleFieldChange(key, val)}
                          error={isInvalid ? `${field.label} is required` : null}
                          disabled={locked}
                          labelSuffix={lockReason}
                        />
                      )}

                      {field.type === 'RICH_TEXT' && (
                        <RichText
                          label={field.label}
                          fieldKey={key}
                          pasteFieldNames={pasteFieldNames}
                          placeholder={field.placeholder}
                          required={field.required}
                          value={value}
                          onChange={(val) => handleFieldChange(key, val)}
                          error={isInvalid ? `${field.label} is required` : null}
                          disabled={locked}
                          labelSuffix={lockReason}
                        />
                      )}

                      {field.type === 'IMAGE' && (
                        <ImageField
                          field={field}
                          value={value}
                          draftId={activeDraftId}
                          disabled={locked || !activeDraftId}
                          lockReason={lockReason}
                          uploadInfo={imageInfo}
                          meta={imageInfo?.images?.find(i => i.url === value)}
                          aspect={key === 'certificate_image' ? 'certificate' : 'video'}
                          onUploaded={(result) => handleImageUploaded(key, result)}
                          onRemove={() => handleFieldChange(key, '')}
                          onConfirm={setConfirmModal}
                        />
                      )}

                      {field.type === 'REPEATER' && (
                        <RepeaterBuilder
                          label={field.label}
                          required={field.required}
                          subfields={field.subfields}
                          value={value}
                          onChange={(val) => handleFieldChange(key, val)}
                          error={isInvalid ? `Requires at least ${field.minItems || 1} item(s)` : null}
                          disabled={locked}
                        />
                      )}

                      <FieldTags
                        className="mt-1.5"
                        target={wordpressTargets?.targets?.[activePageType]?.[key]}
                        checkedLive={!!wordpressTargets?.checkedLive?.[activePageType]}
                        aiGenerated={!!field.aiAssist}
                      />

                      {field.aiAssist && !isSummaryPage && (
                        (currentUser.role === 'senior' && draftStatus === 'senior_review') ||
                        (currentUser.role === 'admin' && draftStatus === 'admin_review')
                      ) && (
                        <AiFieldToolbar
                          pageType={activePageType}
                          draftId={activeDraftId}
                          fieldKey={key}
                          fieldLabel={field.label}
                          fieldInstructions={field.aiAssist.instructions}
                          outputFormat={aiOutputFormat(field)}
                          value={value}
                          onChange={(val) => handleFieldChange(key, val)}
                          facts={aiFacts}
                          currentUserRole={currentUser.role}
                          onGenerated={refreshCostSummary}
                        />
                      )}
                    </div>
                  );
                };

                return (
                  <div
                    key={sec.id}
                    id={`section-${sec.id}`}
                    className={`bg-white border rounded-xl shadow-premium overflow-hidden transition-all duration-300 ${
                      secHasErrors ? 'border-danger/50 ring-1 ring-danger/10' : 'border-border hover:shadow-premium-hover'
                    }`}
                  >
                    {/* Collapsible Card Header */}
                    <div
                      onClick={() => toggleSection(sec.id)}
                      className={`px-5 py-4 flex justify-between items-center cursor-pointer select-none transition-colors ${
                        secHasErrors ? 'bg-danger-soft' : 'bg-white hover:bg-off/70'
                      } ${!isCollapsed ? 'border-b border-border' : ''}`}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${secHasErrors ? 'bg-danger/15 text-danger' : 'bg-navy-soft text-navy'}`}>
                          <IconComponent className="w-4 h-4" />
                        </div>
                        <h3 className="text-sm font-bold text-navy tracking-wide">
                          {sec.title}
                        </h3>
                      </div>

                      <div className="flex items-center gap-2.5">
                        {isRequiredBadge && (
                          <span className="hidden sm:inline-block bg-orange-soft text-[9px] font-bold tracking-widest uppercase px-2 py-0.5 rounded-full text-orange">
                            Required
                          </span>
                        )}
                        <ChevronRight className={`w-4 h-4 text-muted transition-transform duration-200 ${isCollapsed ? '' : 'rotate-90'}`} />
                      </div>
                    </div>

                    {/* Section Fields Body */}
                    {!isCollapsed && (
                      <div className="p-5 bg-white">
                        {sec.description && (
                          <p className="text-xs text-muted font-medium mb-4 italic pb-3 border-b border-border">
                            {sec.description}
                          </p>
                        )}

                        {/* Dynamic Field Renderer — short TEXT_INPUT runs pack into a grid,
                            long-form fields (textarea/rich text/repeater) stay full-width */}
                        <div className="space-y-4">
                          {(isSummaryPage ? sec.fields.map(f => ({ type: 'single', fields: [f] })) : groupFieldsForLayout(sec.fields)).map((group, gi) => (
                            group.type === 'grid' ? (
                              <div key={gi} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-4">
                                {group.fields.map(field => renderField(field))}
                              </div>
                            ) : (
                              renderField(group.fields[0])
                            )
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </main>

          </div>

          {/* LIVE ACF PAYLOAD SLIDE-OVER (on-demand, triggered by "Preview JSON") */}
          <div
            className={`fixed inset-0 z-50 bg-black/50 backdrop-blur-sm transition-opacity duration-300 ${
              showPreviewModal ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
            }`}
            onClick={() => { setShowPreviewModal(false); cancelJsonEditMode(); }}
          />
          <aside
            className={`fixed top-0 right-0 z-50 h-full w-full max-w-[440px] bg-navy-deep text-white flex flex-col shadow-2xl transition-transform duration-300 ${
              showPreviewModal ? 'translate-x-0' : 'translate-x-full'
            }`}
          >
            {/* Header */}
            <div className="p-4 bg-black/20 border-b border-white/10 flex justify-between items-center shrink-0">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-300 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-orange"></span>
                {showJsonEditMode ? 'Edit JSON' : 'Live ACF Payload'}
              </span>

              <div className="flex gap-2">
                {!showJsonEditMode && (
                  <button
                    onClick={openJsonEditMode}
                    className="p-1.5 hover:bg-white/10 rounded text-gray-300 transition-colors"
                    title="Edit JSON"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
                <button
                  onClick={() => handleCopyJSON(acfPayload)}
                  className="p-1.5 hover:bg-white/10 rounded text-gray-300 transition-colors"
                  title="Copy JSON to Clipboard"
                >
                  {copiedIndicator ? (
                    <Check className="w-4 h-4 text-green-success" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
                <button
                  onClick={() => { setShowPreviewModal(false); cancelJsonEditMode(); }}
                  className="p-1.5 hover:bg-white/10 rounded text-gray-300 transition-colors"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Validation Status Panel */}
            {!showJsonEditMode && (
              <div className="p-4 bg-black/10 border-b border-white/10 shrink-0">
                <div className="flex justify-between items-center mb-2">
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Validation Status</span>
                  {currentValidation.isValid ? (
                    <span className="text-[10px] bg-green-success/20 border border-green-success/40 px-2 py-0.5 rounded text-green-success font-bold">
                      ALL PASS
                    </span>
                  ) : (
                    <span className="text-[10px] bg-danger/20 border border-danger/40 px-2 py-0.5 rounded text-red-300 font-bold">
                      INCOMPLETE
                    </span>
                  )}
                </div>

                {/* Missing fields summary */}
                {!currentValidation.isValid && (
                  <div className="mt-2 text-[10px] text-red-300 space-y-1 max-h-32 overflow-y-auto styled-scrollbar">
                    <p className="font-bold text-[9px] uppercase tracking-wide text-gray-400">Missing Required Fields:</p>
                    {currentValidation.errors.map((err, i) => (
                      <div key={i} className="flex gap-1.5 items-start">
                        <CornerDownRight className="w-3 h-3 text-orange shrink-0 mt-0.5" />
                        <span className="text-gray-300">{err}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Code Pre container / Edit textarea */}
            <div className="flex-1 p-4 overflow-auto styled-scrollbar font-mono text-xs select-text bg-black/20 flex flex-col">
              {showJsonEditMode ? (
                <>
                  <textarea
                    value={jsonEditText}
                    onChange={(e) => setJsonEditText(e.target.value)}
                    spellCheck={false}
                    className="flex-1 w-full bg-transparent text-gray-100 outline-none resize-none whitespace-pre font-mono"
                  />
                  {jsonEditError && (
                    <p className="mt-2 text-[11px] text-red-300 font-semibold shrink-0">{jsonEditError}</p>
                  )}
                </>
              ) : (
                <pre
                  className="whitespace-pre-wrap"
                  dangerouslySetInnerHTML={{ __html: highlightJSON(acfPayload) }}
                />
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-black/20 border-t border-white/10 flex justify-between items-center shrink-0">
              {showJsonEditMode ? (
                <>
                  <button
                    onClick={cancelJsonEditMode}
                    className="text-xs font-bold text-gray-300 hover:text-white px-4 py-2 rounded transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={applyJsonChanges}
                    className="bg-orange hover:bg-orange-hover text-white text-xs font-bold px-4 py-2 rounded transition-colors"
                  >
                    Apply Changes
                  </button>
                </>
              ) : (
                <>
                  <div className="text-xs text-gray-400 font-medium">
                    {progressPercent}% required fields filled
                  </div>
                  <button
                    onClick={() => {
                      setShowPreviewModal(false);
                      handleDownloadAttempt();
                    }}
                    className="bg-orange hover:bg-orange-hover text-white text-xs font-bold px-4 py-2 rounded transition-colors"
                  >
                    Validate & Download
                  </button>
                </>
              )}
            </div>
          </aside>

          {/* VALIDATION SUCCESS MODAL */}
          {showSuccessModal && (
            <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6">
              <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl text-center border border-border">
                <div className="w-16 h-16 bg-green-soft rounded-full flex items-center justify-center mx-auto mb-4 text-green-success">
                  <CheckCircle className="w-10 h-10" />
                </div>
                <h3 className="text-xl font-extrabold text-navy mb-2 uppercase">Validation Passed!</h3>
                <p className="text-sm text-muted mb-6">
                  The ACF payload structure is 100% complete and validated. You can download the JSON file and import it directly.
                </p>
                <div className="flex gap-3">
                  <button
                    onClick={() => setShowSuccessModal(false)}
                    className="flex-1 bg-off hover:bg-border text-navy text-xs font-bold py-3 rounded-lg border border-border transition-colors"
                  >
                    Go Back
                  </button>
                  <button
                    onClick={executeDownload}
                    className="flex-1 bg-orange hover:bg-orange-hover text-white text-xs font-bold py-3 rounded-lg shadow-md transition-colors"
                  >
                    Download JSON File
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* BULK PASTE MODAL */}
          {showBulkPasteModal && (
            <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6">
              <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-border">
                <div className="flex justify-between items-center mb-4">
                  <h3 className="text-lg font-extrabold text-navy uppercase tracking-wide flex items-center gap-2">
                    <ClipboardPaste className="w-5 h-5 text-orange" />
                    Paste Data
                  </h3>
                  <button
                    onClick={() => { setShowBulkPasteModal(false); setBulkPasteResult(null); }}
                    className="p-1.5 text-muted hover:text-navy rounded hover:bg-off transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {!bulkPasteResult ? (
                  <>
                    <p className="text-xs text-muted font-medium mb-3">
                      Copy a two-column table — from a spreadsheet, a doc, or <code>key: value</code> / <code>key=value</code> lines — and paste it below. Every row jumps to its matching field automatically. To fill a repeater (Fee Plans, Job Profiles, FAQs, etc.), start that block with the field's own name on its own line, then its table right below it.
                    </p>
                    <textarea
                      autoFocus
                      onPaste={handleBulkPasteEvent}
                      placeholder={'university_name\tNMIMS\nhero_description\tShort description here...\n\nFee Plans\nSemester 1\t45000\nSemester 2\t45000'}
                      rows={8}
                      className="w-full px-4 py-2.5 rounded-lg border border-border bg-off text-navy placeholder:text-muted/50 focus:outline-none focus:ring-2 focus:ring-navy/15 focus:border-navy text-xs font-mono resize-none"
                    />
                  </>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-green-success font-bold text-sm">
                      <CheckCircle className="w-5 h-5" />
                      {bulkPasteResult.matchedCount} field{bulkPasteResult.matchedCount === 1 ? '' : 's'} filled
                    </div>

                    {bulkPasteResult.matchedLabels.length > 0 && (
                      <div className="text-xs text-muted max-h-32 overflow-y-auto space-y-1 bg-off rounded-lg p-3 border border-border">
                        {bulkPasteResult.matchedLabels.map((l, i) => (
                          <div key={i} className="flex items-center gap-1.5">
                            <Check className="w-3 h-3 text-green-success shrink-0" />
                            {l}
                          </div>
                        ))}
                      </div>
                    )}

                    {bulkPasteResult.lockedLabels?.length > 0 && (
                      <div className="pt-1">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-orange mb-1.5">
                          Skipped (locked for you right now):
                        </p>
                        <div className="text-xs text-muted space-y-1 max-h-24 overflow-y-auto">
                          {bulkPasteResult.lockedLabels.map((l, i) => (
                            <div key={i}>{l}</div>
                          ))}
                        </div>
                      </div>
                    )}

                    {bulkPasteResult.unmatched.length > 0 && (
                      <div className="pt-1">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-orange mb-1.5">
                          Unmatched keys (no field found):
                        </p>
                        <div className="text-xs text-muted space-y-1 max-h-24 overflow-y-auto font-mono">
                          {bulkPasteResult.unmatched.map((k, i) => (
                            <div key={i}>{k}</div>
                          ))}
                        </div>
                      </div>
                    )}

                    <button
                      onClick={() => { setShowBulkPasteModal(false); setBulkPasteResult(null); }}
                      className="w-full mt-2 bg-navy hover:bg-navy-hover text-white text-xs font-bold py-3 rounded-lg transition-colors"
                    >
                      Done
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SHARED STATUS-ACTION NOTE MODAL — send-to-senior / send-to-admin / revert-to-intern / revert-to-senior */}
          {noteModal && (
            <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6">
              <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-border">
                <div className="flex justify-between items-center mb-4">
                  <h3 className="text-lg font-extrabold text-navy uppercase tracking-wide flex items-center gap-2">
                    {(() => { const Icon = NOTE_MODAL_CONFIG[noteModal].icon; return <Icon className="w-5 h-5 text-orange" />; })()}
                    {NOTE_MODAL_CONFIG[noteModal].heading}
                  </h3>
                  <button
                    onClick={() => setNoteModal(null)}
                    className="p-1.5 text-muted hover:text-navy rounded hover:bg-off transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <p className="text-xs text-muted font-medium mb-3">
                  {NOTE_MODAL_CONFIG[noteModal].helperText}
                </p>
                <textarea
                  autoFocus
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder={NOTE_MODAL_CONFIG[noteModal].placeholder}
                  rows={6}
                  className="w-full px-4 py-2.5 rounded-lg border border-border bg-off text-navy placeholder:text-muted/50 focus:outline-none focus:ring-2 focus:ring-navy/15 focus:border-navy text-xs resize-y"
                />

                <div className="flex gap-2 mt-4">
                  <button
                    onClick={() => setNoteModal(null)}
                    className="flex-1 bg-off hover:bg-border text-navy text-xs font-bold py-3 rounded-lg transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSubmitNoteAction}
                    disabled={isSubmittingNote}
                    className="flex-1 bg-navy hover:bg-navy-hover disabled:opacity-50 text-white text-xs font-bold py-3 rounded-lg transition-colors"
                  >
                    {isSubmittingNote ? NOTE_MODAL_CONFIG[noteModal].submittingLabel : NOTE_MODAL_CONFIG[noteModal].submitLabel}
                  </button>
                </div>
              </div>
            </div>
          )}

        </div>
      )}

    </div>
  );
}

// Top-level gate: invite/reset links must work regardless of auth status (a currently logged-in
// user clicking their own generated invite link should still see the accept screen, since
// accepting creates a separate new account rather than touching their own session). Everything
// else is gated on the current auth status before any of ContentStudioApp's internals run.
// While a request waits for the backend to wake up (see services/httpClient.js), say so - otherwise
// a minute of nothing reads as "it's broken". At most once a minute.
function useServerWakingNotice() {
  const toast = useToast();
  useEffect(() => {
    let lastShownAt = 0;
    return onServerWaking(() => {
      if (Date.now() - lastShownAt < 60_000) return;
      lastShownAt = Date.now();
      toast.info('The server is starting up after being idle - this can take up to a minute. It will carry on by itself.', 20000);
    });
  }, [toast]);
}

// The Admin on a phone gets the phone screens (src/phone); everyone else, and every larger screen, the
// full site. Decided as the page loads, never while someone is working.
const openedOnPhone = () => isPhoneScreen({
  width: window.innerWidth,
  coarsePointer: window.matchMedia('(pointer: coarse)').matches,
  shortSide: Math.min(window.screen.width, window.screen.height)
});

function App() {
  const { currentUser, status } = useAuth();
  const [onPhone, setOnPhone] = useState(openedOnPhone);
  useServerWakingNotice();

  const inviteMatch = window.location.pathname.match(/^\/invite\/([^/]+)$/);
  if (inviteMatch) return <InviteAcceptScreen token={inviteMatch[1]} />;

  const resetMatch = window.location.pathname.match(/^\/reset\/([^/]+)$/);
  if (resetMatch) return <PasswordResetScreen token={resetMatch[1]} />;

  if (status === 'loading') return null;
  if (status === 'needs-bootstrap') return <BootstrapScreen />;
  if (status === 'logged-out') return <LoginScreen />;
  if (onPhone && currentUser?.role === 'admin') return <PhoneApp onOpenFullSite={() => setOnPhone(false)} />;

  return <ContentStudioApp />;
}

export default App;
