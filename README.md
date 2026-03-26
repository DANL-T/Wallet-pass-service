# pass-service (Cloud Run ready)

Minimal HTTP service to generate Apple Wallet passes from Google Sheets data.

## Structure

- `template/` — pass model (pass.json and images). Copy your existing pass assets here (icon.png, logo.png, etc.).
- `certs/` — place or mount certificates here (WWDR.pem, pass.pem, pass.key) or point env vars to their locations.
- `index.js` — Express server exposing POST `/generate-pass`.
- `package.json` — deps: express, passkit-generator.

## Env vars

- `WWDR_CERT_PATH` (default `certs/WWDR.pem`)
- `SIGNER_CERT_PATH` (default `certs/pass.pem`)
- `SIGNER_KEY_PATH` (default `certs/pass.key`)
- `SIGNER_KEY_PASSPHRASE` (default empty)
- `PASS_TEMPLATE_DIR` (default `template`)
- `BUCKET_NAME` (optional; if set, uploads .pkpass to this GCS bucket and returns a signed URL JSON)
- `SIGNED_URL_TTL_SECONDS` (optional; default 86400 seconds for signed URL expiry)
- `PORT` (Cloud Run uses 8080)

## Request

`POST /generate-pass`

```json
{
  "firstName": "John",
  "lastName": "Smith",
  "email": "john@example.com",
  "course": "AHA BLS Provider",
  "courseDate": "2026-02-25",
  "renewalDate": "2028-02-25",
  "certificateCode": "CERT123456"
}
```

Logic:

- verifyUrl: if course contains "AHA" (case-insensitive) → `https://ecards.heart.org/student/myecards`; else `https://www.redcross.org/take-a-class/qrcode?certnumber={code}`
- barcode.message = verifyUrl; barcode.altText = certificateCode
- ISSUE DATE = courseDate, RENEWAL DUE = renewalDate

Response:

- If `BUCKET_NAME` is set: JSON `{ "passUrl": "<signed-url>" }` (signed URL valid for `SIGNED_URL_TTL_SECONDS`).
- Otherwise: `.pkpass` binary (Content-Type: application/vnd.apple.pkpass) — useful for local testing without GCS.

## Local run

```
cd pass-service
npm install
npm start
# POST to http://localhost:8080/generate-pass
```

Place your certs under `certs/` or set env vars to existing ones in parent folder to avoid copies, e.g.:

```
WWDR_CERT_PATH=../WWDR.pem \
SIGNER_CERT_PATH=../pass.pem \
SIGNER_KEY_PATH=../pass.key \
SIGNER_KEY_PASSPHRASE="yourpass" \
npm start
```

## Deploy (Cloud Run, example)

```
gcloud builds submit --tag gcr.io/PROJECT_ID/pass-service

gcloud run deploy pass-service \
  --image gcr.io/PROJECT_ID/pass-service \
  --region REGION \
  --allow-unauthenticated \  # or add IAM/auth proxy
  --set-env-vars "WWDR_CERT_PATH=/secrets/WWDR.pem,SIGNER_CERT_PATH=/secrets/pass.pem,SIGNER_KEY_PATH=/secrets/pass.key,SIGNER_KEY_PASSPHRASE=...,BUCKET_NAME=your-bucket,SIGNED_URL_TTL_SECONDS=86400" \
  --mount-secrets \
    "/secrets/WWDR.pem=projects/PROJECT_ID/secrets/WWDR/versions/latest" \
    "/secrets/pass.pem=projects/PROJECT_ID/secrets/pass-cert/versions/latest" \
    "/secrets/pass.key=projects/PROJECT_ID/secrets/pass-key/versions/latest"

GCS access: ensure Cloud Run service account has `Storage Object Admin` (or write + signUrl) on the bucket, and bucket CORS allows signed URL download as needed.
```

## Notes

- Keep original manual flow untouched: certs/assets remain in parent folder; this service reads copies or mounted secrets.
- Apps Script 调度：UrlFetch POST 到 Cloud Run URL，带 API Key/鉴权头（自行加中间件）。
