import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import os from "os";
import { PKPass } from "passkit-generator";
import { Storage } from "@google-cloud/storage";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 8080;
const TEMPLATE_DIR =
  process.env.PASS_TEMPLATE_DIR || path.join(__dirname, "template");
const CERT_WWDR =
  process.env.WWDR_CERT_PATH || path.join(__dirname, "certs", "WWDR.pem");
const CERT_SIGNER =
  process.env.SIGNER_CERT_PATH || path.join(__dirname, "certs", "pass.pem");
const KEY_SIGNER =
  process.env.SIGNER_KEY_PATH || path.join(__dirname, "certs", "pass.key");
const KEY_PASSPHRASE = process.env.SIGNER_KEY_PASSPHRASE || "";
const BUCKET_NAME = process.env.BUCKET_NAME || "";
const SIGNED_URL_TTL_SECONDS = Number(
  process.env.SIGNED_URL_TTL_SECONDS || 86400,
);
const storage = new Storage();

const app = express();
app.use(express.json({ limit: "2mb" }));

function computeVerifyUrl(course, certificateCode) {
  if (/aha/i.test(course || "")) {
    return "https://ecards.heart.org/student/myecards";
  }
  return `https://www.redcross.org/take-a-class/qrcode?certnumber=${encodeURIComponent(certificateCode || "")}`;
}

function normalizeDateString(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function required(fieldName, value) {
  if (!value) {
    throw new Error(`Missing required field: ${fieldName}`);
  }
  return value;
}

app.post("/generate-pass", async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      email,
      course,
      courseDate,
      renewalDate,
      certificateCode,
    } = req.body || {};

    required("firstName", firstName);
    required("lastName", lastName);
    required("course", course);
    required("courseDate", courseDate);
    required("renewalDate", renewalDate);
    required("certificateCode", certificateCode);

    const verifyUrl = computeVerifyUrl(course, certificateCode);
    const issuedIso = normalizeDateString(courseDate);
    const renewIso = normalizeDateString(renewalDate);

    if (!issuedIso) throw new Error("Invalid courseDate");
    if (!renewIso) throw new Error("Invalid renewalDate");

    // Create pass instance from template
    const certificates = {
      wwdr: fs.readFileSync(CERT_WWDR),
      signerCert: fs.readFileSync(CERT_SIGNER),
      signerKey: fs.readFileSync(KEY_SIGNER),
    };
    if (KEY_PASSPHRASE) {
      certificates.signerKeyPassphrase = KEY_PASSPHRASE;
    }

    const pass = await PKPass.from({
      model: TEMPLATE_DIR,
      certificates,
    });

    pass.serialNumber = certificateCode;

    const setField = (listName, key, value) => {
      const list = pass[listName];
      if (!Array.isArray(list)) return;
      const field = list.find((f) => f.key === key);
      if (field) field.value = value;
    };

    const fullName = `${firstName} ${lastName}`.trim();
    setField("primaryFields", "name", fullName);
    setField("secondaryFields", "course", course);
    setField("secondaryFields", "certificateId", certificateCode);

    setField("auxiliaryFields", "issued", issuedIso);
    setField("auxiliaryFields", "expires", renewIso);

    setField("backFields", "verify", verifyUrl);

    if (Array.isArray(pass.barcodes) && pass.barcodes.length > 0) {
      pass.barcodes[0].message = verifyUrl;
      pass.barcodes[0].altText = certificateCode;
    }

    // Build pass buffer
    const pkpassBuffer = await pass.getAsBuffer();

    // If configured with BUCKET_NAME, upload and return signed URL for Apps Script email
    if (BUCKET_NAME) {
      const objectKey = `passes/${certificateCode}.pkpass`;
      const bucket = storage.bucket(BUCKET_NAME);
      const file = bucket.file(objectKey);

      await file.save(pkpassBuffer, {
        resumable: false,
        contentType: "application/vnd.apple.pkpass",
        metadata: { contentType: "application/vnd.apple.pkpass" },
      });

      const expires = Date.now() + SIGNED_URL_TTL_SECONDS * 1000;
      const [signedUrl] = await file.getSignedUrl({
        action: "read",
        version: "v4",
        expires,
      });

      res.status(200).json({ passUrl: signedUrl });
      return;
    }

    // Fallback: return binary (useful for local testing without bucket)
    res.setHeader("Content-Type", "application/vnd.apple.pkpass");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${certificateCode}.pkpass"`,
    );
    res.status(200).send(pkpassBuffer);
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || "Failed to generate pass" });
  }
});

app.get("/healthz", (_req, res) => res.status(200).send("ok"));

app.listen(PORT, () => {
  console.log(`Pass service listening on port ${PORT}`);
});
