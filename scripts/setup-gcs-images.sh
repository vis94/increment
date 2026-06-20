#!/usr/bin/env bash
#
# Increment — finish GCS event-image setup. The bucket itself already exists; this script does the
# access-control + credential steps (run by YOU, the project owner):
#   1. make objects public-read (event posters are public)
#   2. create a dedicated least-privilege service account that can WRITE images
#   3. mint a key for that SA (for the Render `increment-api` service)
#
# Idempotent — safe to re-run. Requires: gcloud, authed as an owner of the project.
#
#   bash scripts/setup-gcs-images.sh
#
set -euo pipefail

PROJECT="increment-454105"
BUCKET="increment-454105-event-media"
SA_NAME="increment-storage"
SA_EMAIL="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
KEY_FILE="increment-storage-key.json"

echo "→ project=$PROJECT  bucket=gs://$BUCKET  sa=$SA_EMAIL"

gcloud services enable storage.googleapis.com --project "$PROJECT"

# Create the bucket if it doesn't exist yet (already created during setup, so usually a no-op).
if ! gcloud storage buckets describe "gs://$BUCKET" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" --project "$PROJECT" \
    --location us-central1 --uniform-bucket-level-access --no-public-access-prevention
fi

# 1) Public read — buyers load posters straight from GCS via <img src>.
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --project "$PROJECT" --member=allUsers --role=roles/storage.objectViewer

# 2) Dedicated SA that can only manage objects in this bucket (least privilege).
if ! gcloud iam service-accounts describe "$SA_EMAIL" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT" \
    --display-name "Increment image storage"
fi

# A freshly-created SA takes a few seconds to propagate into IAM — retry the grant so this isn't
# a race ("service account does not exist" right after creating it).
echo "  granting object-admin on the bucket (retrying for IAM propagation)…"
granted=""
for i in $(seq 1 12); do
  if gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --project "$PROJECT" \
       --member="serviceAccount:$SA_EMAIL" --role=roles/storage.objectAdmin >/dev/null 2>&1; then
    granted="yes"; echo "  ✓ granted"; break
  fi
  echo "  …SA not visible yet (attempt $i/12) — waiting 8s"; sleep 8
done
if [ -z "$granted" ]; then
  echo "  ✗ grant still failing after retries — wait a minute and re-run this script."; exit 1
fi

# 3) Key for Render. SECRET — upload to Render, then delete the local copy. Guarded so re-runs
# don't pile up extra keys.
if [ -f "$KEY_FILE" ]; then
  echo "  $KEY_FILE already exists — leaving it (delete it and re-run to mint a fresh key)."
else
  gcloud iam service-accounts keys create "$KEY_FILE" --project "$PROJECT" --iam-account "$SA_EMAIL"
fi

cat <<EOF

✓ Bucket gs://$BUCKET is public-read; $SA_EMAIL can write images.

NEXT — Render dashboard → "increment-api" service → Environment:
  • Secret Files: add "$KEY_FILE" (paste its contents). Render mounts it at
    /etc/secrets/$KEY_FILE — you do NOT choose the path.
  • Environment Variables:
      GOOGLE_APPLICATION_CREDENTIALS = /etc/secrets/$KEY_FILE
      GCS_BUCKET                     = $BUCKET
  • Save → it redeploys. Uploads now land in GCS instead of the local fallback.

Then DELETE the local key: rm $KEY_FILE   (it's gitignored, but don't keep it around)
EOF
