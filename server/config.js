import 'dotenv/config';

// Reads a numeric env var, falling back to `fallback` when it's unset or not a number - a typo in
// an env var must never silently turn a limit into NaN (which would disable every comparison).
function numberFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

// A switch: on only when it's set to true.
const isOn = (name) => (process.env[name] || '').trim().toLowerCase() === 'true';

// "course:<folder id>,blog:<folder id>" -> [{ pageType, id }]
const foldersFromEnv = (name) => (process.env[name] || '').split(',').map(part => part.trim()).filter(Boolean)
  .map(part => {
    const [pageType, id = ''] = part.split(':').map(s => s.trim());
    return { pageType, id };
  });

export const config = {
  port: Number(process.env.PORT || 4000),
  // Neon (hosted Postgres) connection string, e.g. postgres://user:pass@ep-xxx.neon.tech/dbname?sslmode=require
  databaseUrl: process.env.DATABASE_URL || '',

  // Deployed frontend origin (e.g. https://your-app.vercel.app) — used only for the CORS
  // allowlist below. Unset in local dev on purpose: the Vite proxy already makes frontend/backend
  // requests same-origin from the browser's point of view, so CORS never actually applies there.
  frontendUrl: process.env.FRONTEND_URL || '',

  // Shared with the document parser (micro app): it signs every draft it hands over with this
  // (POST /api/import/parser-draft). Unset = the import route is off.
  parserImportSecret: process.env.PARSER_IMPORT_SECRET || '',

  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5',

  // The Claude model that writes the automated blogs (ai/blogSection.js). claude-sonnet-5-6 costs half.
  blogModel: process.env.BLOG_MODEL || 'claude-opus-5-6',

  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o',

  editorialScoreThreshold: Number(process.env.EDITORIAL_SCORE_THRESHOLD || 7.5),

  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS || 24 * 14),
  inviteTtlHours: Number(process.env.INVITE_TTL_HOURS || 48),
  passwordResetTtlHours: Number(process.env.PASSWORD_RESET_TTL_HOURS || 48),

  // Marks the session cookie Secure (HTTPS-only) once actually deployed — local dev serves plain
  // HTTP, where a Secure cookie would just get silently dropped by the browser. Override with
  // COOKIE_SECURE=true/false if the deployment's TLS setup doesn't match NODE_ENV.
  cookieSecure: process.env.COOKIE_SECURE != null
    ? process.env.COOKIE_SECURE === 'true'
    : process.env.NODE_ENV === 'production',

  // Approximate — drifts with the market. Update periodically rather than trusting long-term.
  usdToInrRate: Number(process.env.USD_TO_INR_RATE || 96),

  // The DegreeBaba chatbot's catalog sync (server/integrations/chatbotSync.js). Off unless both are
  // set; the secret is the one the chatbot (db-sde/chat_bot) has as CATALOG_WEBHOOK_SECRET.
  chatbot: {
    baseUrl: (process.env.CHATBOT_BASE_URL || '').trim().replace(/\/+$/, ''),
    webhookSecret: process.env.CHATBOT_CATALOG_WEBHOOK_SECRET || ''
  },

  // The knowledge base (server/kb/): the team's Google Docs, read with a Google service account that can
  // only view them. Off unless these two and the Gemini key are set. Who it signs in as isn't set here: at Google
  // the job runs as that account, and elsewhere Google's library looks at GOOGLE_APPLICATION_CREDENTIALS.
  knowledgeBase: {
    // The content sheet, whose "University Course Map" tab says what each document is.
    sheetId: (process.env.KB_SHEET_ID || '').trim(),
    // The content folders, each with the type of page kept in it.
    folders: foldersFromEnv('KB_FOLDERS'),
    // The Claude model that lists each page's facts. Changing it means every page is read again.
    model: process.env.KB_MODEL || 'claude-haiku-5-5',
    // The sync runs as a job at Google (cloud/kb-sync/), so this server leaves it alone and never signs in to Google.
    syncedByJob: isOn('KB_SYNC_JOB')
  },
  blogs: {
    // Whether Content Studio writes the drafts of approved topics, checks their facts and suggests links, which costs AI
    // money. While it's off, a person writes them. The server and the job each have this setting (cloud/kb-sync/README.md).
    drafting: isOn('BLOG_DRAFTING'),
    // Whether Content Studio looks for topics, and checks the ones that people add (server/blogTopics/), which costs AI money and
    // DataForSEO's. The server and the job each have this setting, too.
    topics: isOn('BLOG_TOPICS'),
    // The blogs' Google Docs (server/blogDocs/), written by the same job. Off unless this is set: the id of the shared
    // drive (or a folder in one) they go in. Only a shared drive works: a login for programs can't own files.
    folderId: (process.env.BLOGS_FOLDER_ID || '').trim(),
    // Whether each blog gets a row in the content sheet, too. The job's login has to be an Editor of the sheet for that.
    sheetRows: isOn('BLOG_SHEET_ROWS'),
    // The website where an approved blog becomes a draft (server/blogWordpress/send.js). The same job makes it. Apart from
    // `wordpress` below, which is for the pages: so blogs have a login of their own, and can go to another website. Off
    // unless all three are set.
    wordpress: {
      siteUrl: (process.env.BLOG_WORDPRESS_SITE_URL || '').trim().replace(/\/+$/, ''),
      appUser: (process.env.BLOG_WORDPRESS_APP_USER || '').trim(),
      appPassword: (process.env.BLOG_WORDPRESS_APP_PASSWORD || '').trim(),
      settings: 'BLOG_WORDPRESS'
    }
  },
  google: {
    driveUrl: 'https://www.googleapis.com/drive/v3',
    uploadUrl: 'https://www.googleapis.com/upload/drive/v3',
    docsUrl: 'https://docs.googleapis.com/v1',
    sheetsUrl: 'https://sheets.googleapis.com/v4'
  },
  // Makes the knowledge base's sections searchable by meaning (server/integrations/geminiEmbeddings.js).
  gemini: {
    apiKey: (process.env.GEMINI_API_KEY || '').trim(),
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta'
  },
  // What Google shows for a blog's keywords, and what those websites say (server/integrations/dataForSeo.js). Without both, no
  // draft is written. The password is the one for programs, not the account's own.
  dataForSeo: {
    login: (process.env.DATAFORSEO_LOGIN || '').trim(),
    password: (process.env.DATAFORSEO_PASSWORD || '').trim(),
    baseUrl: 'https://api.dataforseo.com/v3'
  },
  // Which other websites have a blog's text (server/integrations/copyscape.js). Without both, nobody looks for that.
  copyscape: {
    username: (process.env.COPYSCAPE_USERNAME || '').trim(),
    apiKey: (process.env.COPYSCAPE_API_KEY || '').trim(),
    baseUrl: 'https://www.copyscape.com/api/'
  },

  wordpress: {
    siteUrl: (process.env.WORDPRESS_SITE_URL || '').replace(/\/+$/, ''),
    appUser: process.env.WORDPRESS_APP_USER || '',
    appPassword: process.env.WORDPRESS_APP_PASSWORD || '',
    settings: 'WORDPRESS', // what the names of its settings start with
    // REST bases of the site's custom post types (wp-json/wp/v2/<slug>). The defaults are the
    // DegreeBaba site's own, as listed by its wp-json/wp/v2/types.
    postTypeSlugs: {
      university: process.env.WORDPRESS_POST_TYPE_UNIVERSITY || 'university',
      course: process.env.WORDPRESS_POST_TYPE_COURSE || 'course',
      specialization: process.env.WORDPRESS_POST_TYPE_SPECIALIZATION || 'specialization',
      // Found by trial against the live site: blog posts are WordPress's own posts; category pages
      // are their own post type ("categories" is the taxonomy, not these pages).
      blog: process.env.WORDPRESS_POST_TYPE_BLOG || 'posts',
      category: process.env.WORDPRESS_POST_TYPE_CATEGORY || 'category-page'
    }
  },

  // Hard ceilings on everything that costs money or database capacity, each overridable by env var
  // without a code change. These exist because both real outages so far were "nothing stopped it":
  // the Anthropic balance ran dry, then the database's monthly data-transfer quota ran out.
  // tests/limits.test.js and tests/static-guards.test.js fail if any of these protections is
  // removed or bypassed.
  limits: {
    // Total Claude + GPT spend allowed per UTC day across the whole app (from generation_logs +
    // evaluation_logs). New AI requests are refused with a clear message once reached. <= 0 = no cap.
    aiDailyBudgetUsd: numberFromEnv('AI_DAILY_BUDGET_USD', 15),
    // The knowledge base's own limit per UTC day (from kb_usage), so that reading documents can't use up
    // the writers' budget. Once reached, reading carries on the next day. <= 0 = no cap.
    kbDailyBudgetUsd: numberFromEnv('KB_DAILY_BUDGET_USD', 5),
    // Image generation/regeneration requests per user per hour (each one is a paid FLUX + Claude
    // call in image_pipeline/, and a blog page is 4 images).
    imageGenerationsPerHour: numberFromEnv('IMAGE_GENERATIONS_PER_HOUR', 30),
    // Any authenticated API request, per user per 5 minutes - normal use (polls, autosave, edits)
    // is well under 100; this only exists to stop a runaway browser tab or script from hammering
    // the database.
    apiRequestsPer5Min: numberFromEnv('API_REQUESTS_PER_5_MIN', 600),
    // Failed sign-in attempts per email address per 15 minutes before that account is paused.
    loginFailuresPer15Min: numberFromEnv('LOGIN_FAILURES_PER_15_MIN', 10),
    // Postgres kills any single statement running longer than this (protects billed compute from
    // a runaway query), and gives up connecting after connectTimeout instead of hanging forever.
    dbStatementTimeoutMs: numberFromEnv('DB_STATEMENT_TIMEOUT_MS', 15000),
    dbConnectTimeoutMs: numberFromEnv('DB_CONNECT_TIMEOUT_MS', 10000),
    // Outbound calls to services we don't control. The image pipeline gets longer because a
    // freshly woken Render instance can take ~30-50s to answer its first request.
    imagePipelineTimeoutMs: numberFromEnv('IMAGE_PIPELINE_TIMEOUT_MS', 60000),
    wordpressTimeoutMs: numberFromEnv('WORDPRESS_TIMEOUT_MS', 30000),
    // The chatbot runs on Render too and may need a minute to wake; a send that times out is retried.
    chatbotTimeoutMs: numberFromEnv('CHATBOT_TIMEOUT_MS', 60000),
    // Google Drive and Sheets: turning a long document into text takes Google a while.
    googleTimeoutMs: numberFromEnv('GOOGLE_TIMEOUT_MS', 60000),
    geminiTimeoutMs: numberFromEnv('GEMINI_TIMEOUT_MS', 60000),
    // DataForSEO itself gives up after 260 seconds, when it also looks up where Google's links lead.
    dataForSeoTimeoutMs: numberFromEnv('DATAFORSEO_TIMEOUT_MS', 270000),
    // Copyscape searches the internet and then reads up to 10 pages in full.
    copyscapeTimeoutMs: numberFromEnv('COPYSCAPE_TIMEOUT_MS', 180000),
    // Hero / Certificate images: the largest file a writer may upload (and the largest one publishing
    // will fetch back from Cloudinary), and how long a Cloudinary upload or download may take.
    imageUploadMaxBytes: numberFromEnv('IMAGE_UPLOAD_MAX_BYTES', 10 * 1024 * 1024),
    cloudinaryTimeoutMs: numberFromEnv('CLOUDINARY_TIMEOUT_MS', 60000)
  },

  // Cloudinary, where uploaded Hero / Certificate images are kept (server/integrations/cloudinaryClient.js)
  // - the same account the image_pipeline service uses. CLOUDINARY_URL
  // (cloudinary://<key>:<secret>@<cloud>, from the Cloudinary console) or the three separate values.
  cloudinary: {
    url: (process.env.CLOUDINARY_URL || '').trim(),
    cloudName: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
    apiKey: (process.env.CLOUDINARY_API_KEY || '').trim(),
    apiSecret: (process.env.CLOUDINARY_API_SECRET || '').trim(),
    folder: 'degreebaba',
    // Publishing downloads an image field's file only from here, so a hand-typed address in a field
    // can't make the server fetch from anywhere else (tests add their stand-in server).
    imageOrigins: ['https://res.cloudinary.com']
  },

  // The separate Python/FastAPI image-generation service (image_pipeline/) — see
  // server/integrations/imagePipelineClient.js. The shared key travels server-side only, same
  // convention as the WordPress app password above; the browser never sees it.
  imagePipeline: {
    baseUrl: (process.env.IMAGE_PIPELINE_URL || 'http://localhost:8001').replace(/\/+$/, ''),
    apiKey: process.env.IMAGE_PIPELINE_API_KEY || ''
  }
};

// These errors reach people using the live app, where the fix is the hosting dashboard, not a file.
const WHERE_TO_SET_ENV = 'On the live app, add it under the server\'s Environment settings on Render and redeploy; when running locally, put it in content_studio/.env (see .env.example).';

// Called at the point an AI provider is actually invoked (not at server boot) so the rest of
// the backend — DB, health check, non-AI routes — stays usable even before keys are configured.
export function assertAnthropicConfigured() {
  if (!config.anthropicApiKey) {
    throw new Error(`ANTHROPIC_API_KEY is not set. ${WHERE_TO_SET_ENV}`);
  }
}

export function assertOpenAiConfigured() {
  if (!config.openaiApiKey) {
    throw new Error(`OPENAI_API_KEY is not set. ${WHERE_TO_SET_ENV}`);
  }
}

export function assertWordpressConfigured() {
  const missing = ['siteUrl', 'appUser', 'appPassword'].filter(key => !config.wordpress[key]);
  if (missing.length) {
    const envNames = { siteUrl: 'WORDPRESS_SITE_URL', appUser: 'WORDPRESS_APP_USER', appPassword: 'WORDPRESS_APP_PASSWORD' };
    throw new Error(`WordPress is not configured. Missing: ${missing.map(k => envNames[k]).join(', ')}. ${WHERE_TO_SET_ENV}`);
  }
}

export function assertImagePipelineConfigured() {
  if (!config.imagePipeline.apiKey) {
    throw new Error('IMAGE_PIPELINE_API_KEY is not set. Add it to content_studio/.env (see .env.example) — image_pipeline/ reads this same file.');
  }
}
