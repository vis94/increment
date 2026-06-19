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
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --project "$PROJECT" --member="serviceAccount:$SA_EMAIL" --role=roles/storage.objectAdmin

# 3) Key for Render. SECRET — upload to Render, then delete the local copy.
gcloud iam service-accounts keys create "$KEY_FILE" \
  --project "$PROJECT" --iam-account "$SA_EMAIL"

cat <<EOF

✓ Bucket gs://$BUCKET is public-read; $SA_EMAIL can write images.

NEXT — Render dashboard → "increment-api" service → Environment:
  • Secret Files: add "$KEY_FILE" (paste its contents), mount path /etc/gcp/sa.json
  • Environment Variables:
      GOOGLE_APPLICATION_CREDENTIALS = /etc/gcp/sa.json
      GCS_BUCKET                     = $BUCKET
  • Save → it redeploys. Uploads now land in GCS instead of the local fallback.

Then DELETE the local key: rm $KEY_FILE   (it's gitignored, but don't keep it around)
EOF
