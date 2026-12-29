# The knowledge base's sync job

Reads the team's Google Docs into the knowledge base (`server/kb/`), on Google Cloud Run. It runs there because a job
at Google can sign in to Google Drive without a key file, and because the app's own server on Render goes to sleep.

- **The job** `content-studio-sync` runs `server/job.js` once and ends. It signs in as the login the documents are
  shared with, which can only view them.
- **Two timers** (Cloud Scheduler) start it: every 15 minutes from 8 am to 10 pm, and every hour at night. Only one sync
  runs at a time; a second one sees that and ends.
- **The app on Render** only shows the result. "Sync now" and publishing a page leave word in the database (`kb_state`),
  and the next run does it.

## Setting it up

1. The version of the app with migration `025_knowledge_base_job.sql` must be live: the job waits for it.
2. The Google project needs a payment card. The job should stay inside Cloud Run's free allowance.
3. Copy `settings.example.env` to `settings.env` and fill it in.
4. In [Google Cloud Shell](https://shell.cloud.google.com), in the project's folder: `bash cloud/kb-sync/deploy.sh`. It
   asks for five keys, the same ones the server on Render has, and keeps them in Google's Secret Manager. It can be run
   again at any time.
5. On Render, give the server `KB_SHEET_ID`, `KB_FOLDERS`, `GEMINI_API_KEY` and `KB_SYNC_JOB=true`. With the last one it
   leaves the reading to the job.

## Afterwards

- **After a change in `server/` or `src/config/`** that the sync uses, run `deploy.sh` again with the new code (in
  Cloud Shell, get it first: `git pull`, or upload it again). Merging updates Render, not this job.
- **After changing a key**, such as the database password: `bash cloud/kb-sync/deploy.sh DATABASE_URL`.
- **To pause it**, pause both timers in Cloud Scheduler. Nothing is lost; it catches up when they run again.
- **When something is wrong**, the Admin's Knowledge base screen says so. If the job itself can't run, its log is in
  Cloud Run, under Jobs.
