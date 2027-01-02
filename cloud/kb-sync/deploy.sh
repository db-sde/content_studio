#!/usr/bin/env bash
# Puts the sync job (the knowledge base, and the blogs' Google Docs) on Google Cloud, or updates it (README.md). Run it
# in Google Cloud Shell, in the project's folder:
#   bash cloud/kb-sync/deploy.sh                 everything; asks only for keys Google doesn't have yet
#   bash cloud/kb-sync/deploy.sh DATABASE_URL    the same, and asks for this key again (after it was changed)
set -euo pipefail

REGION=us-east4 # Virginia, next to the database
JOB=content-studio-sync
SECRETS=(DATABASE_URL ANTHROPIC_API_KEY GEMINI_API_KEY WORDPRESS_APP_USER WORDPRESS_APP_PASSWORD)
# Every check wakes the database, which then stays awake for 5 minutes. Its free plan has 400 hours a month at the
# smallest size, and stops the app's database when they're used up. Hourly at night, when hardly anyone edits a
# document, leaves enough of them for the app.
DAY='*/15 8-21 * * *'
NIGHT='0 22-23,0-7 * * *'

step() { printf '\n%s\n' "$1"; }
stop() { printf '\nSTOPPED: %s\n' "$1" >&2; exit 1; }
g() { gcloud "$@" --project="$PROJECT" --quiet; }

command -v gcloud > /dev/null || stop "run this in Google Cloud Shell."
[ -f server/job.js ] || stop "run this in the project's folder, the one with server/ in it."
[ -f cloud/kb-sync/settings.env ] || stop "cloud/kb-sync/settings.env is missing. settings.example.env says what goes in it."
. cloud/kb-sync/settings.env
for name in PROJECT LOGIN KB_SHEET_ID KB_FOLDERS WORDPRESS_SITE_URL; do
  [ -n "${!name:-}" ] || stop "$name is empty in cloud/kb-sync/settings.env."
done
[ -n "${BLOGS_FOLDER_ID:-}" ] || printf '\nNOTE: BLOGS_FOLDER_ID is empty in cloud/kb-sync/settings.env, so blogs are not saved to Google Drive.\n'
if [ "${BLOG_DRAFTING:-}" = true ]; then
  [ -n "${DATAFORSEO_LOGIN:-}" ] || stop "BLOG_DRAFTING needs DATAFORSEO_LOGIN in cloud/kb-sync/settings.env: no blog is written without looking at Google."
  printf '\nNOTE: BLOG_DRAFTING is on, so the job writes the drafts of approved topics. That costs AI money, and a little at DataForSEO.\n'
else printf '\nNOTE: BLOG_DRAFTING is off in cloud/kb-sync/settings.env, so the job writes no drafts.\n'; fi
if [ "${BLOG_TOPICS:-}" = true ]; then
  [ -n "${DATAFORSEO_LOGIN:-}" ] || stop "BLOG_TOPICS needs DATAFORSEO_LOGIN in cloud/kb-sync/settings.env."
  printf '\nNOTE: BLOG_TOPICS is on, so the job looks for blog topics. That costs money at DataForSEO and for AI.\n'
else printf '\nNOTE: BLOG_TOPICS is off in cloud/kb-sync/settings.env, so the job looks for no topics.\n'; fi
if [ -n "${BLOG_WORDPRESS_SITE_URL:-}" ]; then
  SECRETS+=(BLOG_WORDPRESS_APP_USER BLOG_WORDPRESS_APP_PASSWORD)
  printf '\nNOTE: approved blogs become drafts on %s.\n' "$BLOG_WORDPRESS_SITE_URL"
else printf '\nNOTE: BLOG_WORDPRESS_SITE_URL is empty in cloud/kb-sync/settings.env, so approved blogs are not sent to WordPress.\n'; fi
[ -z "${DATAFORSEO_LOGIN:-}" ] || SECRETS+=(DATAFORSEO_PASSWORD)
if [ -n "${COPYSCAPE_USERNAME:-}" ]; then SECRETS+=(COPYSCAPE_API_KEY)
else printf '\nNOTE: COPYSCAPE_USERNAME is empty in cloud/kb-sync/settings.env, so drafts are not compared with other websites.\n'; fi
for name in "$@"; do
  [[ " ${SECRETS[*]} " == *" $name "* ]] || stop "there is no key called $name. The keys are: ${SECRETS[*]}"
done

step "1. Looking for the payment card"
[ "$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)')" = True ] ||
  stop "the project has no payment card yet. Add it first, then run this again."
echo "   Found."

step "2. Switching on the Google services it needs (a minute or two)"
g services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudscheduler.googleapis.com docs.googleapis.com
# The login that builds the job's package.
builder="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
g iam service-accounts describe "$builder" > /dev/null 2>&1 || g services enable compute.googleapis.com
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$builder" --role=roles/run.builder \
  --condition=None --quiet > /dev/null
echo "   Done."

step "3. The keys. What you paste stays invisible, and goes only into Google's Secret Manager"
for name in "${SECRETS[@]}"; do
  if g secrets versions describe latest --secret="$name" > /dev/null 2>&1 && [[ " $* " != *" $name "* ]]; then
    echo "   $name: already there."
  else
    read -rsp "   Paste $name and press Enter: " value; echo
    value="$(printf '%s' "$value" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    [ -n "$value" ] || stop "nothing was pasted for $name. Run this again."
    if [ "$name" = DATABASE_URL ] && ! [[ "$value" =~ ^postgres(ql)?://[^[:space:]\'\"]+$ ]]; then
      stop "that isn't a database address: it has to start with postgresql:// and have nothing around it. Run this again."
    fi
    g secrets describe "$name" > /dev/null 2>&1 || g secrets create "$name" --replication-policy=automatic > /dev/null
    printf '%s' "$value" | g secrets versions add "$name" --data-file=- > /dev/null
    value=
    echo "   $name: saved."
  fi
  g secrets add-iam-policy-binding "$name" --member="serviceAccount:$LOGIN" --role=roles/secretmanager.secretAccessor > /dev/null
done

step "4. Building the job and putting it online (a few minutes)"
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
mkdir "$build/source"
cp -R package.json package-lock.json server src "$build/source/"
rm -rf "$build/source/server/data" # a local database, on a developer's computer
find "$build/source" -name '.env*' -delete
cp cloud/kb-sync/Dockerfile "$build/source/Dockerfile"
for name in KB_SHEET_ID KB_FOLDERS WORDPRESS_SITE_URL BLOG_WORDPRESS_SITE_URL BLOGS_FOLDER_ID BLOG_SHEET_ROWS BLOG_DRAFTING BLOG_TOPICS KB_DAILY_BUDGET_USD KB_MODEL AI_DAILY_BUDGET_USD BLOG_MODEL DATAFORSEO_LOGIN COPYSCAPE_USERNAME; do
  [ -z "${!name:-}" ] || printf "%s: '%s'\n" "$name" "${!name}"
done > "$build/settings.yaml"
# Not again by itself when it fails: the next one starts soon enough.
g run jobs deploy "$JOB" --region="$REGION" --source="$build/source" --service-account="$LOGIN" \
  --cpu=1 --memory=512Mi --task-timeout=7200 --max-retries=0 --env-vars-file="$build/settings.yaml" \
  --set-secrets="$(printf '%s\n' "${SECRETS[@]}" | sed 's/.*/&=&:latest/' | paste -sd, -)" ||
  stop "Google couldn't build it; the lines above say why. The first time, its permission may need 5 minutes: then run this again."
g run jobs add-iam-policy-binding "$JOB" --region="$REGION" --member="serviceAccount:$LOGIN" --role=roles/run.invoker > /dev/null

step "5. The timer: every 15 minutes from 8 am to 10 pm, every hour at night (Indian time)"
timer() {
  local action=create
  if g scheduler jobs describe "$1" --location="$REGION" > /dev/null 2>&1; then action=update; fi
  g scheduler jobs "$action" http "$1" --location="$REGION" --schedule="$2" --time-zone=Asia/Kolkata --http-method=POST \
    --uri="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$JOB:run" \
    --oauth-service-account-email="$LOGIN" > /dev/null
}
timer "$JOB-day" "$DAY"
timer "$JOB-night" "$NIGHT"
echo "   Set."

step "6. Starting the first sync"
g run jobs execute "$JOB" --region="$REGION" --async > /dev/null
echo "   Started. It goes on at Google, so you can close this window."
printf '\nDONE. See how it goes: https://console.cloud.google.com/run/jobs/details/%s/%s/executions?project=%s\n' "$REGION" "$JOB" "$PROJECT"
