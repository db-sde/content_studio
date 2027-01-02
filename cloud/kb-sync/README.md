# The knowledge base's sync job

Reads the team's Google Docs into the knowledge base (`server/kb/`), keeps a Google Doc and a row in the content sheet
for every automated blog (`server/blogDocs/`), makes the approved blogs' drafts in WordPress (`server/blogWordpress/`) and
writes the drafts of approved topics (`server/blogDrafting/`), on Google Cloud Run. It runs there because a job at Google
can sign in to Google Drive without a key file, and because the app's own server on Render goes to sleep.

- **The job** `content-studio-sync` runs `server/job.js` once and ends. It signs in as the login the documents are
  shared with, which can only view them. It may write in two places: the "Automated blogs" shared drive and the content
  sheet, where it only touches the blogs' own rows in the "Blogs" tab.
- **Two timers** (Cloud Scheduler) start it: every 15 minutes from 8 am to 10 pm, and every hour at night. Only one sync
  runs at a time; a second one sees that and ends.
- **Drafts** are written in small steps, each stored when it's done. Two runs at the same time work on different blogs,
  and a run that is ended halfway costs at most one step.
- **The app on Render** only shows the result. "Sync now" and publishing a page leave word in the database (`kb_state`),
  and the next run does it.

## Setting it up

1. The version of the app with migration `025_knowledge_base_job.sql` must be live: the job waits for it.
2. The Google project needs a payment card. The job should stay inside Cloud Run's free allowance.
3. For the blogs, make a shared drive "Automated blogs" in Google Drive and add the login as Content manager. It has to
   be a shared drive: a login for programs can't own files. For the blogs' rows in the content sheet, make the login an Editor of the sheet
   and set `BLOG_SHEET_ROWS=true` in `settings.env`.
4. Copy `settings.example.env` to `settings.env` and fill it in.
5. In [Google Cloud Shell](https://shell.cloud.google.com), in the project's folder: `bash cloud/kb-sync/deploy.sh`. It
   asks for five keys, the same ones the server on Render has, and keeps them in Google's Secret Manager. With a
   `DATAFORSEO_LOGIN` in `settings.env` it also asks for that account's password for programs. The server on Render needs
   both only to check a topic right when someone adds it.
   With a `BLOG_WORDPRESS_SITE_URL` it asks for the login of that website; the server on Render needs all three, too, to
   say how an approved blog stands and to publish it. With a `COPYSCAPE_USERNAME` it asks for that account's API key; the
   server on Render needs both, too, for the button in the editor.
   It can be run again at any time.
6. On Render, give the server `KB_SHEET_ID`, `KB_FOLDERS`, `GEMINI_API_KEY` and `KB_SYNC_JOB=true`. With the last one it
   leaves the reading to the job.

## Afterwards

- **After a change in `server/`, `src/config/` or `src/utils/`** that the job uses, run `deploy.sh` again with the new code (in
  Cloud Shell, get it first: `git pull`, or upload it again). Merging updates Render, not this job.
- **After changing a key**, such as the database password: `bash cloud/kb-sync/deploy.sh DATABASE_URL`.
- **To have it write the drafts**, which needs a `DATAFORSEO_LOGIN`, set `BLOG_DRAFTING=true` in two places: first for the server on Render, then in
  `settings.env`, and run `deploy.sh` again. To stop it, the other way round: `settings.env` and `deploy.sh`, then Render.
  In this order the job never writes, and pays for, a draft that the app has left to a person. A run that is under way
  goes on for up to an hour.
- **To have it look for blog topics**, set `BLOG_TOPICS=true` in the same two places. The first search starts when a Senior or the
  Admin presses "Find topics now" in Blogs > Topic suggestions; after that there's one at the start of each month, unless the
  Admin turns that off in Blogs > Settings, where the competitors and the words to look for are, too. A search takes up to an
  hour, over several runs. Each finished part of it is stored, so nothing is paid for twice.
- **To pause it**, pause both timers in Cloud Scheduler. Nothing is lost; it catches up when they run again.
- **Changing a blog in its Google Doc** is fine: the job never writes over that. Content Studio shows it, and a person
  pulls the new text in. Pictures, colours and comments stay in the Doc only until the blog is changed in Content Studio.
  A Doc with open suggestions or a second tab isn't written to at all; the blog's page says so.
- **An approved blog's draft in WordPress** is made once. After that the job only looks at it, so what people add in
  WordPress is safe: which images, category and tags it has, whether it's still there, and whether someone put it live. The
  Admin publishes it in Content Studio, which the server on Render does. When a draft is deleted, the Admin can take the
  approval back.
- **A published blog** goes into the knowledge base at the next run, as it reads in WordPress. Once a day the job also looks
  for blogs that were edited or taken offline there. New blogs link only to those on degreebaba.com, never to a test site's.
- **To send blogs to another website**, change `BLOG_WORDPRESS_SITE_URL` in `settings.env` and run
  `deploy.sh BLOG_WORDPRESS_APP_USER BLOG_WORDPRESS_APP_PASSWORD`, then set the same three on Render. Blogs that are
  already on the old website stay there. The Admin takes their approval back and approves them again.
- **The "Blogs" tab of the content sheet** may be sorted, and its columns moved. A blog's row is known by its folder's
  link. A row that someone takes out isn't added again.
- **When something is wrong**, the Admin's Knowledge base screen says so. If the job itself can't run, its log is in
  Cloud Run, under Jobs.
