import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import dotenv from "dotenv";
import express from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { createClient } from "@supabase/supabase-js";
import { verifyCredentials, createAdminClient, createContextClient } from "@supabase/server/core";
import { GoogleGenAI } from "@google/genai";
import { buildComparisonDocxBuffer, buildReviewDocxBuffer } from "./lib/docxBuilder.js";
import { buildReviewPdfBuffer } from "./lib/pdfBuilder.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

// Import internal pdf-parse runner directly to avoid v1.1.1's debug test-file bug in index.js
const pdfParse = require("pdf-parse/lib/pdf-parse.js");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const DEFAULT_FALLBACK_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3-flash-preview",
  "gemini-3.5-flash",
];
const FALLBACK_MODELS = (
  process.env.GEMINI_FALLBACK_MODELS
    ? process.env.GEMINI_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean)
    : DEFAULT_FALLBACK_MODELS
);
const MODEL_CANDIDATES = [...new Set([MODEL, ...FALLBACK_MODELS])];

function isRetryableAiError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  const msg = String(err?.message || "");
  if (status === 401 || status === 403) return false;
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  if (err?.name === "AbortError") return true;
  return /high demand|unavailable|overloaded|try again later|temporarily|rate limit|resource_exhausted|quota|internal error|timed out|fetch failed|econnreset/i.test(
    msg
  );
}

function isHighDemandError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  const msg = String(err?.message || "");
  return status === 503 || /503|high demand|unavailable|overloaded/i.test(msg);
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createInteractionWithFallback(
  ai,
  requestOptions,
  { totalTimeoutMs = 55000, perAttemptTimeoutMs = 24000, timeoutMessage = "The AI request timed out. Please click Regenerate to try again." } = {}
) {
  const deadline = Date.now() + totalTimeoutMs;
  let lastError = null;

  for (let i = 0; i < MODEL_CANDIDATES.length; i++) {
    const model = MODEL_CANDIDATES[i];
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 1500) break;

    const attemptTimeout = Math.max(4000, Math.min(remainingMs - 500, perAttemptTimeoutMs));
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          ...requestOptions,
          model,
        }),
        attemptTimeout,
        timeoutMessage
      );
      if (i > 0) {
        console.info(`Gemini fallback succeeded with model: ${model}`);
      }
      return { interaction, model };
    } catch (err) {
      lastError = err;
      const retryable = isRetryableAiError(err);
      console.warn(
        `Gemini call failed for model ${model} (${err?.status || err?.name || "ERR"}): ${String(err?.message || "").slice(0, 160)}`
      );
      if (!retryable) {
        throw err;
      }
      // Small backoff before trying the next model
      if (i < MODEL_CANDIDATES.length - 1 && deadline - Date.now() > 5000) {
        await sleepMs(400 + Math.floor(Math.random() * 250));
      }
    }
  }

  // One final quick retry on the primary model if enough time remains
  if (deadline - Date.now() > 10000 && lastError && isRetryableAiError(lastError)) {
    try {
      await sleepMs(900);
      const interaction = await withTimeout(
        ai.interactions.create({
          ...requestOptions,
          model: MODEL,
        }),
        Math.max(4000, deadline - Date.now() - 500),
        timeoutMessage
      );
      return { interaction, model: MODEL };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(timeoutMessage);
}
const COMPARE_TIMEOUT_MS = 55 * 1000; // fit within Vercel's 60s maxDuration
const REVIEW_TIMEOUT_MS = 55 * 1000;
const OCR_TIMEOUT_MS = 50 * 1000;
const MAX_OCR_FILE_BYTES = 15 * 1024 * 1024; // 15 MB locally (4.5 MB cap on Vercel)
const MAX_FILE_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB per file
const MAX_JSON_BODY_LIMIT = "1024mb"; // 1 GB text payload limit
const MIN_PAPERS = 2;
const MAX_PAPERS = 5;
const MAX_CHARS_PER_PAPER = 120000;
const GUEST_TRIAL_COOKIE = "pl_guest_trial";
const GUEST_TRIAL_SECRET =
  (process.env.COOKIE_SECRET || "").trim() ||
  crypto
    .createHash("sha256")
    .update(`${process.env.SUPABASE_URL || ""}:${process.env.API_KEY || "paperlens-local"}`)
    .digest("hex");

let cachedPdfjs = null;
let cachedSupabaseAdmin = null;

function getSupabasePublicConfig() {
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ""
  ).trim();
  const configured = Boolean(
    url &&
      anonKey &&
      !url.includes("your-project-ref") &&
      anonKey !== "your_supabase_anon_key_here" &&
      anonKey !== "your_supabase_publishable_key_here"
  );
  return { url, anonKey, configured };
}

function getSupabaseAdminClient() {
  const { url, configured } = getSupabasePublicConfig();
  if (!configured) return null;

  const secretKey = (process.env.SUPABASE_SECRET_KEY || "").trim();
  const legacyServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  if (secretKey && secretKey !== "your_supabase_secret_key_here") {
    if (!cachedSupabaseAdmin) {
      try {
        cachedSupabaseAdmin = createAdminClient();
      } catch (err) {
        console.warn("Falling back to supabase-js admin client:", err.message);
        cachedSupabaseAdmin = createClient(url, secretKey, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        });
      }
    }
    return cachedSupabaseAdmin;
  }

  if (legacyServiceKey && legacyServiceKey !== "your_supabase_service_role_key_here") {
    if (!cachedSupabaseAdmin) {
      cachedSupabaseAdmin = createClient(url, legacyServiceKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      });
    }
    return cachedSupabaseAdmin;
  }

  return null;
}

function parseCookies(req) {
  const header = String(req.headers?.cookie || "");
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function signGuestTrialToken(value = "used") {
  const sig = crypto
    .createHmac("sha256", GUEST_TRIAL_SECRET)
    .update(value)
    .digest("base64url");
  return `${value}.${sig}`;
}

function hasUsedGuestTrial(req) {
  const token = parseCookies(req)[GUEST_TRIAL_COOKIE];
  if (!token || !token.includes(".")) return false;
  const [value, sig] = token.split(".");
  if (value !== "used" || !sig) return false;
  const expected = crypto
    .createHmac("sha256", GUEST_TRIAL_SECRET)
    .update(value)
    .digest("base64url");
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

function setGuestTrialCookie(req, res) {
  const isHttps =
    Boolean(req.secure) || String(req.headers["x-forwarded-proto"] || "").includes("https");
  const token = encodeURIComponent(signGuestTrialToken("used"));
  const parts = [
    `${GUEST_TRIAL_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=31536000",
  ];
  if (isHttps || process.env.VERCEL) {
    parts.push("Secure");
  }
  res.append("Set-Cookie", parts.join("; "));
}

function extractBearerToken(req) {
  const authHeader = String(req.headers?.authorization || "");
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function verifyJwtFromRequest(req) {
  const token = extractBearerToken(req);
  if (!token) return { present: false, user: null, error: null };

  const { configured } = getSupabasePublicConfig();
  if (!configured) {
    return {
      present: true,
      user: null,
      status: 503,
      error:
        "Authentication is not configured on the server yet (missing SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY).",
    };
  }

  try {
    // Primary: verify JWT cryptographically via @supabase/server + SUPABASE_JWKS_URL
    const { data, error } = await verifyCredentials(
      { token, apikey: null },
      { auth: "user" }
    );

    if (!error && data?.userClaims?.id) {
      return {
        present: true,
        user: {
          id: data.userClaims.id,
          email: data.userClaims.email || data.jwtClaims?.email || "",
          role: data.userClaims.role || "authenticated",
        },
        jwtClaims: data.jwtClaims || null,
        error: null,
      };
    }

    console.warn("JWT verification failed:", error?.message || "missing user claims");
    return {
      present: true,
      user: null,
      status: error?.status || 401,
      error: "Your session has expired or is invalid. Please log in again.",
    };
  } catch (err) {
    console.error("Supabase JWT verification error:", err.message);
    return {
      present: true,
      user: null,
      status: 401,
      error: "Your session has expired or is invalid. Please log in again.",
    };
  }
}

function getSupabaseUserClient(token) {
  const { url, anonKey, configured } = getSupabasePublicConfig();
  if (!configured) return null;
  if (token) {
    try {
      return createContextClient({ auth: { token } });
    } catch {
      return createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
    }
  }
  try {
    return createContextClient();
  } catch {
    return createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
}

function isValidEmailAddress(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim());
}

function formatSessionResponse(session, user) {
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
    expires_in: session.expires_in,
    token_type: session.token_type || "bearer",
    user: {
      id: user.id,
      email: user.email,
      user_metadata: user.user_metadata || {},
      email_confirmed_at: user.email_confirmed_at || null,
    },
  };
}

// Strict auth middleware — requires a valid verified Supabase JWT
async function requireAuth(req, res, next) {
  const result = await verifyJwtFromRequest(req);
  if (!result.present) {
    return res.status(401).json({
      error: "Please log in to continue.",
      code: "AUTH_REQUIRED",
    });
  }
  if (result.error || !result.user) {
    return res.status(result.status || 401).json({
      error: result.error || "Unauthorized.",
      code: "INVALID_SESSION",
    });
  }
  req.user = result.user;
  req.accessToken = extractBearerToken(req);
  return next();
}

// Compare/review auth middleware:
// - Always verifies Supabase JWT when an Authorization header is sent (never trusts body user_id)
// - Allows guests 1 free trial comparison (tracked with a signed HttpOnly cookie), then requires signup/login
function optionalAuthWithGuestTrial({ enforceOneTrial = false } = {}) {
  return async (req, res, next) => {
    const result = await verifyJwtFromRequest(req);
    if (result.present) {
      if (result.error || !result.user) {
        return res.status(result.status || 401).json({
          error: result.error || "Invalid session. Please log in again.",
          code: "INVALID_SESSION",
        });
      }
      req.user = result.user;
      req.isGuest = false;
      return next();
    }

    req.user = null;
    req.isGuest = true;

    if (enforceOneTrial && hasUsedGuestTrial(req)) {
      return res.status(403).json({
        error:
          "You've used your free guest comparison. Create a free account or log in to keep comparing and save your history.",
        code: "AUTH_REQUIRED",
      });
    }
    return next();
  };
}

async function getPdfjs() {
  if (!cachedPdfjs) {
    cachedPdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return cachedPdfjs;
}

function joinPageTextItems(items) {
  let out = "";
  let lastY = null;
  let lastEndX = null;

  for (const item of items || []) {
    if (typeof item?.str !== "string") continue;
    const str = item.str;
    const y = Array.isArray(item.transform) ? item.transform[5] : null;
    const x = Array.isArray(item.transform) ? item.transform[4] : null;
    const width = typeof item.width === "number" ? item.width : 0;

    if (out.length > 0 && lastY !== null && y !== null && Math.abs(y - lastY) > 2.5) {
      if (out.endsWith("-") && str && /^[a-z]/.test(str)) {
        out = out.slice(0, -1);
      } else if (!out.endsWith("\n")) {
        out += "\n";
      }
      lastEndX = null;
    } else if (out.length > 0 && str.length > 0 && !/\s$/.test(out) && !/^\s/.test(str)) {
      const gap = lastEndX !== null && x !== null ? x - lastEndX : null;
      if (gap === null || gap > 1.2) {
        out += " ";
      }
    }

    out += str;
    if (item.hasEOL && !out.endsWith("\n")) {
      out += "\n";
      lastEndX = null;
    } else if (x !== null) {
      lastEndX = x + width;
    }
    if (y !== null) {
      lastY = y;
    }
  }

  return out;
}

async function extractTextWithPdfJs(pdfBytes) {
  const pdfjsLib = await getPdfjs();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBytes),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    const pageTexts = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      try {
        const content = await page.getTextContent({ includeMarkedContent: false });
        const pageStr = joinPageTextItems(content.items);
        if (pageStr.trim()) pageTexts.push(pageStr.trim());
      } finally {
        if (typeof page.cleanup === "function") page.cleanup();
      }
    }
    return {
      pages: doc.numPages,
      text: pageTexts.join("\n\n"),
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

async function extractTextWithGeminiOcr(fileBuffer) {
  const ai = getAiClient();
  const { interaction } = await createInteractionWithFallback(
    ai,
    {
      store: false,
      generation_config: {
        thinking_level: "low",
      },
      input: [
        {
          type: "document",
          mime_type: "application/pdf",
          data: fileBuffer.toString("base64"),
        },
        {
          type: "text",
          text: 'Extract and transcribe all readable text from this research paper PDF verbatim, preserving headings, authors, year, sections, tables (as plain text), and references. Do NOT summarize, invent, or add commentary. If the PDF is blank or contains no readable text at all, respond with exactly "[[NO_READABLE_TEXT]]" and nothing else.',
        },
      ],
    },
    {
      totalTimeoutMs: OCR_TIMEOUT_MS,
      perAttemptTimeoutMs: 22000,
      timeoutMessage: "PDF OCR timed out. Please try a smaller PDF or paste its text instead.",
    }
  );

  const raw = String(interaction?.output_text || "").trim();
  if (!raw || raw.includes("[[NO_READABLE_TEXT]]")) {
    return "";
  }
  return raw;
}

async function extractTextFromImagesWithGeminiOcr(images) {
  const ai = getAiClient();
  const contentBlocks = [];

  for (const img of images) {
    contentBlocks.push({
      type: "image",
      mime_type: img.mimeType,
      data: img.data,
    });
  }

  contentBlocks.push({
    type: "text",
    text: 'Extract and transcribe all readable text from these research paper page images in order, verbatim. Preserve headings, authors, year, sections, tables (as plain text), and references. Do NOT summarize, invent, or add commentary. If all images are blank or contain no readable text, respond with exactly "[[NO_READABLE_TEXT]]" and nothing else.',
  });

  const { interaction } = await createInteractionWithFallback(
    ai,
    {
      store: false,
      generation_config: {
        thinking_level: "low",
      },
      input: contentBlocks,
    },
    {
      totalTimeoutMs: OCR_TIMEOUT_MS,
      perAttemptTimeoutMs: 22000,
      timeoutMessage: "Scanned PDF OCR timed out. Please try a smaller PDF or paste its text instead.",
    }
  );

  const raw = String(interaction?.output_text || "").trim();
  if (!raw || raw.includes("[[NO_READABLE_TEXT]]")) {
    return "";
  }
  return raw;
}

function isPasswordError(err) {
  const name = String(err?.name || "");
  const msg = String(err?.message || "");
  return name === "PasswordException" || /password|encrypted/i.test(msg);
}

async function withTimeout(promise, ms, message) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const err = new Error(message);
      err.name = "AbortError";
      reject(err);
    }, ms);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
  }
}

// Trust Vercel / reverse-proxy headers so express-rate-limit identifies real client IPs
app.set("trust proxy", 1);

// Basic security headers (mirror vercel.json for local runs)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  next();
});

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 80,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    error: "Too many requests from this IP. Please wait a few minutes and try again.",
  },
});

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    error: "You have reached the AI request limit (20 per 15 minutes). Please wait a few minutes and try again.",
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 25,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    error: "Too many account requests from this IP. Please wait a few minutes and try again.",
  },
});

app.use("/api", apiLimiter);
app.use(express.json({ limit: MAX_JSON_BODY_LIMIT }));
app.use(express.static(path.join(__dirname, "public")));

// Multer disk storage in OS temp dir so large (up to 1 GB) PDFs don't exhaust RAM;
// every temp file is deleted immediately after parsing.
const uploadTmpDir = path.join(os.tmpdir(), "paperlens-uploads");
fs.mkdirSync(uploadTmpDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadTmpDir),
    filename: (_req, file, cb) => {
      const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      cb(null, `${unique}.pdf`);
    },
  }),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_PAPERS,
  },
  fileFilter: (_req, file, cb) => {
    const isPdfMime = file.mimetype === "application/pdf";
    const isPdfExt = /\.pdf$/i.test(file.originalname || "");
    if (isPdfMime || isPdfExt) {
      cb(null, true);
    } else {
      cb(new Error(`"${file.originalname}" is not a PDF file. Please upload PDF files only.`));
    }
  },
});

// Helper to initialize Gemini client lazily from process.env.API_KEY
function getAiClient() {
  const apiKey = (process.env.API_KEY || "").trim();
  if (!apiKey || apiKey === "your_api_key_here") {
    const err = new Error(
      "Server API key is not configured. Add your API_KEY to the .env file and restart the server."
    );
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({ apiKey });
}

// Keep per-paper text well-bounded and clean
function sanitizePaperText(rawText) {
  const cleaned = String(rawText || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (cleaned.length <= MAX_CHARS_PER_PAPER) {
    return cleaned;
  }

  // Keep beginning (title, abstract, intro, methods) and end (results, limitations, conclusion, references)
  const headSize = 80000;
  const tailSize = 39000;
  return (
    cleaned.slice(0, headSize) +
    "\n\n[...middle section truncated to fit length limit...]\n\n" +
    cleaned.slice(-tailSize)
  );
}

// Strict system prompt enforcing grounded, citation-safe behavior
const BASE_GROUNDING_RULES = `
You are PaperLens, an expert academic research assistant.
STRICT RULES (never violate these):
1. Extract and synthesize information ONLY from the papers explicitly provided by the user below.
2. If any detail (such as authors, year, dataset, limitations, future work, etc.) is missing or unclear in a provided paper, write exactly "Not mentioned" instead of guessing or inferring from outside knowledge.
3. NEVER invent, fabricate, or recall outside citations, DOIs, author names, years, metrics, datasets, or references. Use ONLY the provided papers.
4. Keep your analysis clear, objective, accurate, and grounded in the supplied text.
`.trim();

const COMPARISON_SCHEMA = {
  type: "object",
  properties: {
    executiveSummary: {
      type: "string",
      description:
        "A clear, plain-English 2–3 sentence overview explaining what these papers study together and the main comparative takeaway.",
    },
    papers: {
      type: "array",
      description: "One structured entry per provided paper, in the exact order given.",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "Short label like 'Paper 1', 'Paper 2', etc." },
          title: { type: "string", description: "Exact title from the paper, or 'Not mentioned'." },
          authorsAndYear: {
            type: "string",
            description: "Authors and publication year from the paper, or 'Not mentioned'.",
          },
          researchProblem: {
            type: "string",
            description:
              "Core research problem or objective in 1–2 short, plain-English sentences (no jargon walls), or 'Not mentioned'.",
          },
          methodology: {
            type: "string",
            description:
              "Methods, models, algorithms, or study design as 2–4 concise bullet lines starting with '- ', or 'Not mentioned'.",
          },
          dataset: {
            type: "string",
            description:
              "Datasets, sample size, or benchmarks as short bullet lines starting with '- ' (or a single concise line), or 'Not mentioned'.",
          },
          keyFindings: {
            type: "string",
            description:
              "Primary results and metrics as 2–4 crisp bullet lines starting with '- ' (preserve exact numbers/metrics from the paper), or 'Not mentioned'.",
          },
          strengths: {
            type: "string",
            description:
              "2–3 concrete strengths explicitly supported by the paper as bullet lines starting with '- ', or 'Not mentioned'.",
          },
          limitations: {
            type: "string",
            description:
              "2–3 limitations stated in the paper as bullet lines starting with '- ', or 'Not mentioned'.",
          },
          futureWork: {
            type: "string",
            description:
              "1–3 future directions stated in the paper as bullet lines starting with '- ', or 'Not mentioned'.",
          },
        },
        required: [
          "label",
          "title",
          "authorsAndYear",
          "researchProblem",
          "methodology",
          "dataset",
          "keyFindings",
          "strengths",
          "limitations",
          "futureWork",
        ],
      },
    },
    similarities: {
      type: "array",
      description:
        "3–5 crisp, specific bullet points describing what the provided papers share (topic, goals, architectures, datasets, or findings). Name the papers explicitly (e.g., 'Paper 1 & Paper 2').",
      items: { type: "string" },
    },
    differences: {
      type: "array",
      description:
        "3–6 crisp, specific bullet points contrasting how the papers differ in approach, dataset, metrics, scale, strengths, or scope. Name the papers explicitly.",
      items: { type: "string" },
    },
    researchGaps: {
      type: "array",
      description:
        "3–5 actionable, clearly written open research gaps revealed strictly by comparing the provided papers (their stated limitations, missing comparisons, or suggested future work).",
      items: { type: "string" },
    },
    bestFor: {
      type: "array",
      description:
        "2–4 short recommendations telling a reader which provided paper to read first depending on their goal (grounded strictly in the paper text).",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "Short use-case tag like 'Paper 1' or 'Paper 2'." },
          recommendation: {
            type: "string",
            description: "One short, plain-English sentence explaining when this paper is most useful.",
          },
        },
        required: ["label", "recommendation"],
      },
    },
    similaritiesAndDifferences: {
      type: "string",
      description:
        "A well-formatted, readable summary with short paragraphs comparing the key similarities and key differences across the provided papers.",
    },
    researchGap: {
      type: "string",
      description:
        "A focused, readable summary of the open research gaps revealed solely by comparing the provided papers.",
    },
  },
  required: [
    "executiveSummary",
    "papers",
    "similarities",
    "differences",
    "researchGaps",
    "bestFor",
    "similaritiesAndDifferences",
    "researchGap",
  ],
};

function formatPapersForPrompt(papers) {
  return papers
    .map((p, idx) => {
      const sourceLabel = p.name ? ` (Source: ${p.name})` : "";
      return `=== PAPER ${idx + 1}${sourceLabel} ===\n${sanitizePaperText(p.text)}`;
    })
    .join("\n\n----------------------------------------\n\n");
}

function mapAiError(error) {
  if (error?.statusCode) {
    return { status: error.statusCode, message: error.message };
  }
  const msg = String(error?.message || "");
  const status = error?.status || error?.statusCode || 0;

  if (status === 401 || /api key not valid|invalid api key|unauthorized/i.test(msg)) {
    return {
      status: 401,
      message: "The API key in your .env file appears to be invalid. Please check API_KEY and restart the server.",
    };
  }
  if (status === 429 || /quota|rate limit|resource_exhausted/i.test(msg)) {
    return {
      status: 429,
      message: "The AI API rate limit or quota has been exceeded. Please wait a moment and try again.",
    };
  }
  if (isHighDemandError(error)) {
    return {
      status: 503,
      message:
        "The AI service is temporarily experiencing high demand. We automatically tried backup models—please wait a few seconds and click Regenerate.",
    };
  }
  if (/timed out|aborted|aborterror/i.test(msg) || error?.name === "AbortError") {
    return {
      status: 504,
      message: msg || "The AI request timed out. Please click Regenerate to try again.",
    };
  }
  if (/fetch failed|enotfound|econnreset|network|timeout/i.test(msg)) {
    return {
      status: 502,
      message: "Could not reach the AI service due to a network error. Please check your connection and try again.",
    };
  }
  return {
    status: 502,
    message: msg ? `AI service error: ${msg}` : "An unexpected error occurred while calling the AI service.",
  };
}

// Public client config (ONLY safe public values — never exposes service role or AI API key)
app.get("/api/config", (_req, res) => {
  const { url, anonKey, configured } = getSupabasePublicConfig();
  res.setHeader("Cache-Control", "no-store");
  res.json({
    supabaseConfigured: configured,
    supabaseUrl: configured ? url : "",
    supabaseAnonKey: configured ? anonKey : "",
  });
});

// Health & config status endpoint (never exposes secrets)
app.get("/api/health", (_req, res) => {
  const apiKey = (process.env.API_KEY || "").trim();
  const { configured: supabaseConfigured } = getSupabasePublicConfig();
  res.json({
    ok: true,
    apiKeyConfigured: Boolean(apiKey && apiKey !== "your_api_key_here"),
    supabaseConfigured,
    model: MODEL,
    limits: {
      maxFileSizeMb: 1024,
      maxFileSizeGb: 1,
      minPapers: MIN_PAPERS,
      maxPapers: MAX_PAPERS,
    },
  });
});

// ============================================================================
// Same-origin Auth & Database Proxy Routes
// Routes manual signup/login/dashboard traffic through PaperLens's own origin
// so browser ad-blockers, CORS quirks, or ISP blocks on *.supabase.co never
// cause "Network error" failures. All DB queries still enforce Postgres RLS
// via the caller's verified Supabase JWT.
// ============================================================================

app.post("/api/auth/signup", authLimiter, async (req, res) => {
  const admin = getSupabaseAdminClient();
  const anon = getSupabaseUserClient();
  if (!admin || !anon) {
    return res.status(503).json({
      error: "Accounts are not configured on the server yet.",
    });
  }

  const fullName = String(req.body?.fullName || "").trim().slice(0, 120);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (fullName.length < 2) {
    return res.status(400).json({ error: "Please enter your full name (at least 2 characters)." });
  }
  if (!isValidEmailAddress(email)) {
    return res.status(400).json({ error: "Please enter a valid email address." });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters long." });
  }

  try {
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });

    if (createErr) {
      const msg = String(createErr.message || "").toLowerCase();
      if (msg.includes("already") || msg.includes("exists") || msg.includes("duplicate")) {
        return res.status(409).json({
          error: "An account with this email is already registered. Try logging in instead.",
        });
      }
      return res.status(400).json({
        error: createErr.message || "Could not create your account. Please try again.",
      });
    }

    const userId = created?.user?.id;
    if (userId) {
      await admin
        .from("profiles")
        .upsert({ id: userId, full_name: fullName }, { onConflict: "id" });
    }

    // Sign in immediately so the user redirects straight to their dashboard
    const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({
      email,
      password,
    });
    if (signInErr || !signInData?.session || !signInData?.user) {
      return res.status(201).json({
        ok: true,
        needsLogin: true,
        message: "Account created! Please log in to continue.",
      });
    }

    return res.status(201).json({
      ok: true,
      session: formatSessionResponse(signInData.session, signInData.user),
    });
  } catch (err) {
    console.error("Error in /api/auth/signup:", err.message);
    return res.status(502).json({
      error: "Could not reach the authentication service. Please try again.",
    });
  }
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  const anon = getSupabaseUserClient();
  if (!anon) {
    return res.status(503).json({
      error: "Accounts are not configured on the server yet.",
    });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!isValidEmailAddress(email)) {
    return res.status(400).json({ error: "Please enter a valid email address." });
  }
  if (!password) {
    return res.status(400).json({ error: "Please enter your password." });
  }

  try {
    const { data, error } = await anon.auth.signInWithPassword({ email, password });
    if (error || !data?.session || !data?.user) {
      const msg = String(error?.message || "").toLowerCase();
      if (msg.includes("invalid login credentials")) {
        return res.status(401).json({
          error: "Incorrect email or password. Please check your details and try again.",
        });
      }
      if (msg.includes("email not confirmed")) {
        return res.status(403).json({
          error: "Please verify your email address before logging in.",
        });
      }
      return res.status(401).json({
        error: error?.message || "Could not log in. Please check your credentials.",
      });
    }

    return res.json({
      ok: true,
      session: formatSessionResponse(data.session, data.user),
    });
  } catch (err) {
    console.error("Error in /api/auth/login:", err.message);
    return res.status(502).json({
      error: "Could not reach the authentication service. Please try again.",
    });
  }
});

app.post("/api/auth/refresh", authLimiter, async (req, res) => {
  const anon = getSupabaseUserClient();
  if (!anon) {
    return res.status(503).json({ error: "Accounts are not configured on the server yet." });
  }

  const refreshToken = String(req.body?.refresh_token || "").trim();
  if (!refreshToken) {
    return res.status(400).json({ error: "Missing refresh token." });
  }

  try {
    const { data, error } = await anon.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data?.session || !data?.user) {
      return res.status(401).json({ error: "Session expired. Please log in again." });
    }
    return res.json({
      ok: true,
      session: formatSessionResponse(data.session, data.user),
    });
  } catch {
    return res.status(401).json({ error: "Could not refresh session. Please log in again." });
  }
});

app.post("/api/auth/forgot-password", authLimiter, async (req, res) => {
  const anon = getSupabaseUserClient();
  if (!anon) {
    return res.status(503).json({ error: "Accounts are not configured on the server yet." });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!isValidEmailAddress(email)) {
    return res.status(400).json({ error: "Please enter a valid email address." });
  }

  try {
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0];
    const host = String(req.headers["x-forwarded-host"] || req.get("host") || "paperlens-one.vercel.app");
    const redirectTo = `${proto}://${host}/reset-password`;

    const { error } = await anon.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) {
      const msg = String(error.message || "").toLowerCase();
      if (msg.includes("rate limit")) {
        return res.status(429).json({
          error: "Too many reset emails requested. Please wait a few minutes and try again.",
        });
      }
      return res.status(400).json({ error: error.message || "Could not send reset link." });
    }

    return res.json({
      ok: true,
      message: `If an account exists for ${email}, we sent a password reset link. Please check your inbox and spam folder.`,
    });
  } catch (err) {
    console.error("Error in /api/auth/forgot-password:", err.message);
    return res.status(502).json({
      error: "Could not reach the authentication service. Please try again.",
    });
  }
});

app.post("/api/auth/update-password", authLimiter, requireAuth, async (req, res) => {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    return res.status(503).json({ error: "Password update is not configured on the server yet." });
  }

  const newPassword = String(req.body?.password || "");
  if (newPassword.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters long." });
  }

  try {
    const { error } = await admin.auth.admin.updateUserById(req.user.id, {
      password: newPassword,
    });
    if (error) {
      return res.status(400).json({ error: error.message || "Could not update password." });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("Error in /api/auth/update-password:", err.message);
    return res.status(502).json({ error: "Could not update password right now." });
  }
});

// Profile (RLS-scoped to verified JWT user)
app.get("/api/profile", requireAuth, async (req, res) => {
  const db = getSupabaseUserClient(req.accessToken);
  if (!db) return res.status(503).json({ error: "Database is not configured." });

  try {
    const { data, error } = await db
      .from("profiles")
      .select("id, full_name, created_at")
      .eq("id", req.user.id)
      .maybeSingle();

    if (error) {
      return res.status(500).json({ error: "Could not load your profile." });
    }
    return res.json({ profile: data || null });
  } catch {
    return res.status(502).json({ error: "Could not reach database." });
  }
});

app.patch("/api/profile", requireAuth, async (req, res) => {
  const db = getSupabaseUserClient(req.accessToken);
  const admin = getSupabaseAdminClient();
  if (!db) return res.status(503).json({ error: "Database is not configured." });

  const fullName = String(req.body?.full_name || "").trim().slice(0, 120);
  if (fullName.length < 2) {
    return res.status(400).json({ error: "Please enter a name with at least 2 characters." });
  }

  try {
    const { data, error } = await db
      .from("profiles")
      .upsert({ id: req.user.id, full_name: fullName }, { onConflict: "id" })
      .select("id, full_name, created_at")
      .single();

    if (error) {
      return res.status(500).json({ error: "Could not update your profile." });
    }
    if (admin) {
      await admin.auth.admin.updateUserById(req.user.id, {
        user_metadata: { full_name: fullName },
      }).catch(() => {});
    }
    return res.json({ profile: data });
  } catch {
    return res.status(502).json({ error: "Could not reach database." });
  }
});

// Comparisons CRUD (strictly RLS-scoped via verified JWT user)
app.get("/api/comparisons", requireAuth, async (req, res) => {
  const db = getSupabaseUserClient(req.accessToken);
  if (!db) return res.status(503).json({ error: "Database is not configured." });

  const sort = req.query?.sort === "oldest" ? "oldest" : "newest";
  const offset = Math.max(0, Number(req.query?.offset) || 0);
  const limit = Math.min(50, Math.max(1, Number(req.query?.limit) || 10));

  try {
    const { data, error, count } = await db
      .from("comparisons")
      .select("id, title, paper_names, comparison_result, literature_review, citation_style, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: sort === "oldest" })
      .range(offset, offset + limit - 1);

    if (error) {
      return res.status(500).json({ error: "Could not load comparison history." });
    }

    // Lightweight stats query
    const { data: namesRows } = await db.from("comparisons").select("paper_names, created_at").order("created_at", { ascending: false });
    const totalPapers = Array.isArray(namesRows)
      ? namesRows.reduce((sum, r) => sum + (Array.isArray(r.paper_names) ? r.paper_names.length : 0), 0)
      : 0;
    const latestActivity = Array.isArray(namesRows) && namesRows.length > 0 ? namesRows[0].created_at : null;

    return res.json({
      items: data || [],
      totalCount: typeof count === "number" ? count : (data || []).length,
      totalPapers,
      latestActivity,
    });
  } catch {
    return res.status(502).json({ error: "Could not reach database." });
  }
});

app.post("/api/comparisons", requireAuth, async (req, res) => {
  const db = getSupabaseUserClient(req.accessToken);
  if (!db) return res.status(503).json({ error: "Database is not configured." });

  const title = String(req.body?.title || "Paper Comparison").trim().slice(0, 200) || "Paper Comparison";
  const paperNames = Array.isArray(req.body?.paper_names)
    ? req.body.paper_names.map((n) => String(n || "").slice(0, 200)).filter(Boolean).slice(0, 10)
    : [];
  const comparisonResult = req.body?.comparison_result;
  if (!comparisonResult || typeof comparisonResult !== "object") {
    return res.status(400).json({ error: "Invalid comparison data." });
  }
  const literatureReview = req.body?.literature_review ? String(req.body.literature_review) : null;
  const rawCite = String(req.body?.citation_style || "").toUpperCase();
  const citationStyle = rawCite === "APA" || rawCite === "IEEE" ? rawCite : null;

  try {
    const { data, error } = await db
      .from("comparisons")
      .insert({
        user_id: req.user.id,
        title,
        paper_names: paperNames,
        comparison_result: comparisonResult,
        literature_review: literatureReview,
        citation_style: citationStyle,
      })
      .select("id, title, created_at")
      .single();

    if (error) {
      return res.status(500).json({ error: "Could not save comparison." });
    }
    return res.status(201).json({ comparison: data });
  } catch {
    return res.status(502).json({ error: "Could not reach database." });
  }
});

app.patch("/api/comparisons/:id", requireAuth, async (req, res) => {
  const db = getSupabaseUserClient(req.accessToken);
  if (!db) return res.status(503).json({ error: "Database is not configured." });

  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: "Invalid comparison ID." });
  }

  const update = {};
  if (typeof req.body?.title === "string") {
    const t = req.body.title.trim().slice(0, 200);
    if (!t) return res.status(400).json({ error: "Title cannot be empty." });
    update.title = t;
  }
  if (Array.isArray(req.body?.paper_names)) {
    update.paper_names = req.body.paper_names.map((n) => String(n || "").slice(0, 200)).filter(Boolean).slice(0, 10);
  }
  if (req.body?.comparison_result && typeof req.body.comparison_result === "object") {
    update.comparison_result = req.body.comparison_result;
  }
  if (typeof req.body?.literature_review === "string") {
    update.literature_review = req.body.literature_review;
  }
  if (req.body?.citation_style) {
    const cs = String(req.body.citation_style).toUpperCase();
    if (cs === "APA" || cs === "IEEE") update.citation_style = cs;
  }

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ error: "No valid fields to update." });
  }

  try {
    const { data, error } = await db
      .from("comparisons")
      .update(update)
      .eq("id", id)
      .select("id, title, literature_review, citation_style")
      .single();

    if (error || !data) {
      return res.status(404).json({ error: "Comparison not found or access denied." });
    }
    return res.json({ comparison: data });
  } catch {
    return res.status(502).json({ error: "Could not reach database." });
  }
});

app.delete("/api/comparisons/:id", requireAuth, async (req, res) => {
  const db = getSupabaseUserClient(req.accessToken);
  if (!db) return res.status(503).json({ error: "Database is not configured." });

  const id = String(req.params.id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: "Invalid comparison ID." });
  }

  try {
    const { error } = await db.from("comparisons").delete().eq("id", id);
    if (error) {
      return res.status(500).json({ error: "Could not delete comparison." });
    }
    return res.json({ ok: true });
  } catch {
    return res.status(502).json({ error: "Could not reach database." });
  }
});

// Delete authenticated user account and all their data (uses backend-only secret key)
app.post("/api/account/delete", authLimiter, requireAuth, async (req, res) => {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    return res.status(503).json({
      error:
        "Account deletion is not configured on the server yet. Please add SUPABASE_SECRET_KEY in your environment variables.",
    });
  }

  // Strictly use the verified JWT user ID — never trust any userId in the request body
  const userId = req.user.id;
  try {
    await admin.from("comparisons").delete().eq("user_id", userId);
    await admin.from("profiles").delete().eq("id", userId);

    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) {
      console.error("Failed to delete auth user:", error.message);
      return res.status(500).json({
        error: "Could not complete account deletion. Please try again shortly.",
      });
    }

    return res.json({ ok: true, deleted: true });
  } catch (err) {
    console.error("Error in /api/account/delete:", err.message);
    return res.status(500).json({
      error: "An unexpected error occurred while deleting your account.",
    });
  }
});

// Upload & extract PDF text endpoint (modern pdfjs-dist -> pdf-parse fallback -> Gemini OCR fallback)
app.post("/api/extract-pdfs", (req, res) => {
  upload.array("files", MAX_PAPERS)(req, res, async (uploadErr) => {
    const uploadedFiles = Array.isArray(req.files) ? req.files : [];
    const cleanupUploaded = async () => {
      await Promise.all(
        uploadedFiles.map((f) => (f?.path ? fs.promises.unlink(f.path).catch(() => {}) : Promise.resolve()))
      );
    };

    if (uploadErr) {
      await cleanupUploaded();
      if (uploadErr instanceof multer.MulterError) {
        if (uploadErr.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({
            error: "One of your files exceeds the 1 GB size limit. Please upload a smaller PDF or paste its text instead.",
          });
        }
        if (uploadErr.code === "LIMIT_FILE_COUNT" || uploadErr.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({
            error: `You can upload at most ${MAX_PAPERS} PDF files at a time.`,
          });
        }
        return res.status(400).json({ error: `Upload error: ${uploadErr.message}` });
      }
      return res.status(400).json({ error: uploadErr.message || "Invalid file upload." });
    }

    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: "No PDF files were uploaded." });
    }

    const forceOcr = req.query?.ocr === "1" || req.query?.ocr === "true";
    const apiKeyConfigured = Boolean(
      (process.env.API_KEY || "").trim() && (process.env.API_KEY || "").trim() !== "your_api_key_here"
    );

    const extracted = [];
    const errors = [];

    for (const file of uploadedFiles) {
      try {
        const fileBuffer = await fs.promises.readFile(file.path);
        const standalonePdfBytes = new Uint8Array(
          fileBuffer.buffer.slice(
            fileBuffer.byteOffset,
            fileBuffer.byteOffset + fileBuffer.byteLength
          )
        );

        let text = "";
        let pages = 0;
        let usedOcr = false;

        if (!forceOcr) {
          // Primary: modern pdfjs-dist extraction
          try {
            const pdfjsResult = await extractTextWithPdfJs(standalonePdfBytes);
            text = sanitizePaperText(pdfjsResult.text);
            pages = pdfjsResult.pages || 0;
          } catch (pdfjsErr) {
            if (isPasswordError(pdfjsErr)) {
              errors.push(
                `"${file.originalname}" is password-protected. Please unlock the PDF or paste its text instead.`
              );
              continue;
            }
            console.warn(`pdfjs-dist failed for ${file.originalname}, trying pdf-parse fallback:`, pdfjsErr.message);

            // Secondary fallback: pdf-parse
            try {
              const parsed = await pdfParse(new Uint8Array(standalonePdfBytes));
              text = sanitizePaperText(parsed?.text || "");
              pages = parsed?.numpages || 0;
            } catch (parseErr) {
              if (isPasswordError(parseErr)) {
                errors.push(
                  `"${file.originalname}" is password-protected. Please unlock the PDF or paste its text instead.`
                );
                continue;
              }
              console.warn(`pdf-parse fallback failed for ${file.originalname}:`, parseErr.message);
            }
          }
        }

        // Tertiary fallback: Gemini multimodal PDF OCR for scanned/image-only or tricky PDFs
        let nonSpaceLength = text.replace(/\s+/g, "").length;
        if (nonSpaceLength < 30 && apiKeyConfigured && file.size <= MAX_OCR_FILE_BYTES) {
          try {
            const ocrText = await extractTextWithGeminiOcr(fileBuffer);
            const cleanedOcr = sanitizePaperText(ocrText);
            if (cleanedOcr.replace(/\s+/g, "").length >= 30) {
              text = cleanedOcr;
              nonSpaceLength = text.replace(/\s+/g, "").length;
              usedOcr = true;
            }
          } catch (ocrErr) {
            console.error(`Gemini OCR fallback failed for ${file.originalname}:`, ocrErr.message);
            if (forceOcr) {
              const mapped = mapAiError(ocrErr);
              errors.push(`OCR could not read "${file.originalname}": ${mapped.message}`);
              continue;
            }
          }
        }

        if (nonSpaceLength < 30) {
          errors.push(
            `"${file.originalname}" could not be read or appears to be a scanned image PDF with no selectable text. Try pasting the paper's text or abstract instead.`
          );
          continue;
        }

        const wordCount = text.split(/\s+/).filter(Boolean).length;
        extracted.push({
          name: file.originalname,
          source: "pdf",
          sizeBytes: file.size,
          pages,
          wordCount,
          text,
          ocr: usedOcr,
        });
      } catch (err) {
        console.error(`PDF extraction failed for ${file.originalname}:`, err.message);
        errors.push(
          `"${file.originalname}" is corrupted, password-protected, or unreadable. Please try another PDF or paste its text.`
        );
      } finally {
        if (file.path) {
          await fs.promises.unlink(file.path).catch(() => {});
        }
      }
    }

    if (extracted.length === 0) {
      return res.status(422).json({
        error: errors.join(" "),
        errors,
      });
    }

    return res.json({
      papers: extracted,
      warnings: errors,
    });
  });
});

// OCR rendered page images sent from the browser (enables scanned PDFs up to 1 GB on Vercel)
app.post(
  "/api/ocr-pages",
  aiLimiter,
  optionalAuthWithGuestTrial({ enforceOneTrial: false }),
  async (req, res) => {
  try {
    const fileName = String(req.body?.name || "Scanned PDF").slice(0, 160);
    const totalPages = Math.max(0, Number(req.body?.pages) || 0);
    const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];

    if (rawImages.length === 0) {
      return res.status(400).json({ error: "No page images were provided for OCR." });
    }
    if (rawImages.length > 12) {
      return res.status(400).json({ error: "Too many page images in a single OCR request (max 12)." });
    }

    const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
    const images = [];
    let totalBytes = 0;

    for (const item of rawImages) {
      const mimeType = String(item?.mimeType || "image/jpeg").toLowerCase();
      const data = String(item?.data || "").replace(/^data:[^;]+;base64,/, "").trim();
      if (!allowedTypes.has(mimeType) || !data) {
        return res.status(400).json({ error: "Invalid image data provided for OCR." });
      }
      totalBytes += Math.floor((data.length * 3) / 4);
      if (totalBytes > 4 * 1024 * 1024) {
        return res.status(413).json({
          error: "Rendered OCR page images exceeded the 4 MB request limit.",
        });
      }
      images.push({ mimeType, data });
    }

    const rawText = await extractTextFromImagesWithGeminiOcr(images);
    const text = sanitizePaperText(rawText);
    const nonSpaceLength = text.replace(/\s+/g, "").length;

    if (nonSpaceLength < 30) {
      return res.status(422).json({
        error: `"${fileName}" could not be read or appears to contain no readable text. Try pasting the paper's text or abstract instead.`,
      });
    }

    return res.json({
      paper: {
        name: fileName,
        source: "pdf",
        pages: totalPages || images.length,
        wordCount: text.split(/\s+/).filter(Boolean).length,
        text,
        ocr: true,
      },
    });
  } catch (error) {
    console.error("Error in /api/ocr-pages:", error);
    const mapped = mapAiError(error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// Compare 2-5 papers and return structured JSON
app.post(
  "/api/compare",
  aiLimiter,
  optionalAuthWithGuestTrial({ enforceOneTrial: true }),
  async (req, res) => {
  const startTime = Date.now();
  try {
    const rawPapers = req.body?.papers;
    if (!Array.isArray(rawPapers) || rawPapers.length < MIN_PAPERS || rawPapers.length > MAX_PAPERS) {
      return res.status(400).json({
        error: `Please provide between ${MIN_PAPERS} and ${MAX_PAPERS} papers to compare.`,
      });
    }

    const papers = rawPapers.map((p, idx) => ({
      name: String(p?.name || `Paper ${idx + 1}`).slice(0, 160),
      text: String(p?.text || "").trim(),
    }));

    const invalidIdx = papers.findIndex((p) => p.text.replace(/\s+/g, "").length < 30);
    if (invalidIdx !== -1) {
      return res.status(400).json({
        error: `"${papers[invalidIdx].name}" does not contain enough text to analyze. Please provide at least a short abstract.`,
      });
    }

    const ai = getAiClient();

    const prompt = `
Analyze and compare the following ${papers.length} research papers side by side so a student or researcher can understand them effortlessly at a glance.

WRITING & FORMATTING RULES:
- Use clear, plain, readable academic English—never write dense walls of text.
- For methodology, dataset, keyFindings, strengths, limitations, and futureWork, write 1–4 short bullet lines starting with "- " (separated by newlines) so every point is instantly scannable.
- Preserve exact metrics, numbers, dataset names, authors, and years from the papers.
- In similarities, differences, and researchGaps, always refer to papers explicitly (e.g., "Paper 1", "Paper 2") and make every point concrete and directly comparable.
- In bestFor, give one short, practical takeaway per paper grounded strictly in its text.
- If a detail is not stated in a paper, write exactly "Not mentioned". NEVER invent outside facts, citations, or metrics.
- Return valid JSON strictly matching the requested schema.

${formatPapersForPrompt(papers)}
`.trim();

    const { interaction, model: modelUsed } = await createInteractionWithFallback(
      ai,
      {
        store: false,
        system_instruction: `${BASE_GROUNDING_RULES}\nYou MUST respond with valid JSON matching the provided schema.`,
        input: prompt,
        generation_config: {
          thinking_level: "low",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: COMPARISON_SCHEMA,
        },
      },
      {
        totalTimeoutMs: COMPARE_TIMEOUT_MS,
        perAttemptTimeoutMs: 22000,
        timeoutMessage:
          "Comparison timed out after 55 seconds. Try fewer papers or shorter pasted excerpts, then click Regenerate.",
      }
    );

    const rawText = interaction.output_text || "";
    if (!rawText.trim()) {
      return res.status(502).json({
        error: "The AI service returned an empty response. Please try again.",
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // Fallback: extract JSON object block if wrapped in markdown fences
      const match = rawText.match(/\{[\s\S]*\}/);
      if (!match) {
        return res.status(502).json({
          error: "Could not parse the AI comparison response as JSON. Please click Regenerate.",
        });
      }
      try {
        parsed = JSON.parse(match[0]);
      } catch {
        return res.status(502).json({
          error: "The AI comparison response was incomplete or invalid JSON. Please click Regenerate.",
        });
      }
    }

    // Ensure every expected field exists with safe fallback
    const cleanStringList = (arr) =>
      (Array.isArray(arr) ? arr : [])
        .map((s) => String(s || "").replace(/^[-*•]\s*/, "").trim())
        .filter((s) => s.length > 0 && !/^not mentioned\.?$/i.test(s))
        .slice(0, 8);

    const normalizedPapers = (Array.isArray(parsed.papers) ? parsed.papers : []).slice(0, MAX_PAPERS).map((item, i) => ({
      label: String(item?.label || `Paper ${i + 1}`),
      title: String(item?.title || "Not mentioned"),
      authorsAndYear: String(item?.authorsAndYear || "Not mentioned"),
      researchProblem: String(item?.researchProblem || "Not mentioned"),
      methodology: String(item?.methodology || "Not mentioned"),
      dataset: String(item?.dataset || "Not mentioned"),
      keyFindings: String(item?.keyFindings || "Not mentioned"),
      strengths: String(item?.strengths || "Not mentioned"),
      limitations: String(item?.limitations || "Not mentioned"),
      futureWork: String(item?.futureWork || "Not mentioned"),
    }));

    if (normalizedPapers.length === 0) {
      return res.status(502).json({
        error: "The AI service returned an empty comparison table. Please click Regenerate.",
      });
    }

    const similarities = cleanStringList(parsed?.similarities);
    const differences = cleanStringList(parsed?.differences);
    const researchGaps = cleanStringList(parsed?.researchGaps);
    const bestFor = (Array.isArray(parsed?.bestFor) ? parsed.bestFor : [])
      .map((item, i) => ({
        label: String(item?.label || `Paper ${i + 1}`).trim(),
        recommendation: String(item?.recommendation || "").trim(),
      }))
      .filter((item) => item.recommendation.length > 0)
      .slice(0, MAX_PAPERS);

    const builtSimDiff = [
      similarities.length > 0 ? `Key Similarities:\n${similarities.map((s) => `- ${s}`).join("\n")}` : "",
      differences.length > 0 ? `Key Differences:\n${differences.map((d) => `- ${d}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const builtGaps =
      researchGaps.length > 0 ? researchGaps.map((g) => `- ${g}`).join("\n") : "";

    const executiveSummary = String(parsed?.executiveSummary || "").trim();
    const similaritiesAndDifferences =
      String(parsed?.similaritiesAndDifferences || "").trim() || builtSimDiff || "Not mentioned";
    const researchGap =
      String(parsed?.researchGap || "").trim() || builtGaps || "Not mentioned";

    if (req.isGuest) {
      setGuestTrialCookie(req, res);
    }

    return res.json({
      comparison: {
        executiveSummary,
        papers: normalizedPapers,
        similarities,
        differences,
        researchGaps,
        bestFor,
        similaritiesAndDifferences,
        researchGap,
      },
      model: modelUsed,
      authenticated: Boolean(req.user),
      guestTrialUsed: Boolean(req.isGuest),
      durationMs: Date.now() - startTime,
    });
  } catch (error) {
    console.error("Error in /api/compare:", error);
    const mapped = mapAiError(error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// Generate literature review text from papers (+ optional comparison context)
app.post(
  "/api/review",
  aiLimiter,
  optionalAuthWithGuestTrial({ enforceOneTrial: false }),
  async (req, res) => {
  try {
    const rawPapers = req.body?.papers;
    if (!Array.isArray(rawPapers) || rawPapers.length < MIN_PAPERS || rawPapers.length > MAX_PAPERS) {
      return res.status(400).json({
        error: `Please provide between ${MIN_PAPERS} and ${MAX_PAPERS} papers to generate a literature review.`,
      });
    }

    const papers = rawPapers.map((p, idx) => ({
      name: String(p?.name || `Paper ${idx + 1}`).slice(0, 160),
      text: String(p?.text || "").trim(),
    }));

    const invalidIdx = papers.findIndex((p) => p.text.replace(/\s+/g, "").length < 30);
    if (invalidIdx !== -1) {
      return res.status(400).json({
        error: `"${papers[invalidIdx].name}" does not contain enough text to generate a review. Please provide at least a short abstract.`,
      });
    }

    const length = ["short", "medium", "long"].includes(req.body?.length) ? req.body.length : "medium";
    const citationStyle = ["apa", "ieee"].includes(String(req.body?.citationStyle || "").toLowerCase())
      ? String(req.body.citationStyle).toLowerCase()
      : "apa";
    const tone = ["simple", "academic"].includes(req.body?.tone) ? req.body.tone : "academic";

    const lengthGuide = {
      short: "Target approximately 400–550 words (excluding the reference list). Be concise and focused.",
      medium: "Target approximately 800–1,100 words (excluding the reference list). Provide balanced depth.",
      long: "Target approximately 1,400–1,800 words (excluding the reference list). Provide thorough thematic synthesis.",
    }[length];

    const citationGuide =
      citationStyle === "ieee"
        ? "Use IEEE style: numbered in-text citations in square brackets like [1], [2], and a numbered References list matching those exact numbers."
        : "Use APA 7th edition style: author-year in-text citations like (Author, Year) and an alphabetical References list. If an author or year is missing from a paper, clearly mark it as (Author not mentioned, n.d.) or use the paper title safely without inventing metadata.";

    const toneGuide =
      tone === "simple"
        ? "Write in clear, plain, accessible English suitable for an undergraduate student reading a literature review for the first time. Avoid unnecessary jargon and explain technical terms briefly if they appear in the papers."
        : "Write in formal, scholarly academic prose suitable for a thesis chapter or peer-reviewed literature review. Use precise synthesis language and smooth transitions.";

    const ai = getAiClient();

    const prompt = `
Write a well-structured literature review synthesizing ONLY the ${papers.length} research papers provided below.

REQUIREMENTS:
- Length: ${lengthGuide}
- Citation Style: ${citationGuide}
- Tone: ${toneGuide}
- Grounding: Cite and list ONLY these ${papers.length} provided papers in the reference list. Never invent outside references, DOIs, journal names, page numbers, authors, or years. If bibliographic details are missing, write "Not mentioned" or omit that specific missing detail safely rather than fabricating it.

REQUIRED STRUCTURE (use these exact markdown headings):
## Introduction
Write 2 crisp paragraphs introducing the shared topic and scope of the ${papers.length} reviewed papers.

## Thematic Comparison
Organize by clear sub-themes using ### subheadings (e.g., Methodology & Approach, Datasets & Benchmarks, Key Findings). Compare papers side by side in short, readable paragraphs with **bold key findings/terms** and in-text citations—never write one giant wall of text.

## Research Gaps
List 3–5 concrete open gaps, limitations, and unresolved questions as concise bullet points ("- ") directly supported by the provided papers.

## Conclusion
Summarize the overall takeaway and suggested future directions in 1–2 short, clear paragraphs.

## References
List ONLY the ${papers.length} provided papers cleanly in ${citationStyle.toUpperCase()} style, one per line.

PAPERS:
${formatPapersForPrompt(papers)}
`.trim();

    const { interaction, model: modelUsed } = await createInteractionWithFallback(
      ai,
      {
        store: false,
        system_instruction: BASE_GROUNDING_RULES,
        generation_config: {
          thinking_level: "low",
        },
        input: prompt,
      },
      {
        totalTimeoutMs: REVIEW_TIMEOUT_MS,
        perAttemptTimeoutMs: 24000,
        timeoutMessage:
          "Literature review generation timed out after 55 seconds. Please try a shorter length or click Regenerate.",
      }
    );

    const reviewText = String(interaction.output_text || "").trim();
    if (!reviewText) {
      return res.status(502).json({
        error: "The AI service returned an empty literature review. Please click Regenerate.",
      });
    }

    return res.json({
      review: reviewText,
      meta: {
        length,
        citationStyle: citationStyle.toUpperCase(),
        tone,
        paperCount: papers.length,
        wordCount: reviewText.split(/\s+/).filter(Boolean).length,
        model: modelUsed,
      },
    });
  } catch (error) {
    console.error("Error in /api/review:", error);
    const mapped = mapAiError(error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// Export literature review as .docx
app.post("/api/export-docx", async (req, res) => {
  try {
    const type = req.body?.type === "comparison" ? "comparison" : "review";

    if (type === "comparison") {
      const comparison = req.body?.comparison;
      if (!comparison || !Array.isArray(comparison.papers) || comparison.papers.length === 0) {
        return res.status(400).json({ error: "No comparison data available to export." });
      }
      const buffer = await buildComparisonDocxBuffer({ comparison });
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      res.setHeader("Content-Disposition", 'attachment; filename="PaperLens-Comparison.docx"');
      return res.send(buffer);
    }

    const reviewText = String(req.body?.review || "").trim();
    if (!reviewText) {
      return res.status(400).json({ error: "No literature review text available to export." });
    }

    const buffer = await buildReviewDocxBuffer({
      reviewText,
      meta: req.body?.meta || {},
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    res.setHeader("Content-Disposition", 'attachment; filename="PaperLens-Literature-Review.docx"');
    return res.send(buffer);
  } catch (error) {
    console.error("Error generating .docx:", error);
    return res.status(500).json({ error: "Failed to generate the Word document. Please try downloading as .txt." });
  }
});

// Export literature review as .pdf
app.post("/api/export-pdf", async (req, res) => {
  try {
    const reviewText = String(req.body?.review || "").trim();
    if (!reviewText) {
      return res.status(400).json({ error: "No literature review text available to export." });
    }

    const buffer = await buildReviewPdfBuffer({
      reviewText,
      meta: req.body?.meta || {},
    });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="PaperLens-Literature-Review.pdf"');
    return res.send(buffer);
  } catch (error) {
    console.error("Error generating .pdf:", error);
    return res.status(500).json({
      error: "Failed to generate the PDF document. Please try downloading as .docx or .txt.",
    });
  }
});

// Handle JSON body parsing errors cleanly (e.g., payload too large or invalid JSON)
app.use((err, req, res, next) => {
  if (err && (err.type === "entity.too.large" || err.status === 413)) {
    return res.status(413).json({
      error: "The request payload is too large. Try shorter excerpts or fewer papers.",
    });
  }
  if (err instanceof SyntaxError && "body" in err) {
    return res.status(400).json({ error: "Invalid JSON payload received by server." });
  }
  return next(err);
});

// Catch-all for unknown /api routes
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});

// Clean routes for multi-page auth, dashboard & legal pages (mirrors vercel.json rewrites)
const PAGE_ROUTES = {
  "/signup": "signup.html",
  "/login": "login.html",
  "/forgot-password": "forgot-password.html",
  "/reset-password": "reset-password.html",
  "/dashboard": "dashboard.html",
  "/privacy": "privacy.html",
  "/terms": "terms.html",
};

Object.entries(PAGE_ROUTES).forEach(([route, fileName]) => {
  app.get(route, (_req, res) => {
    if (["/login", "/signup", "/forgot-password", "/reset-password", "/dashboard"].includes(route)) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    res.sendFile(path.join(__dirname, "public", fileName));
  });
});

// Serve single-page app for all other routes
app.use((_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

export default app;

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`PaperLens server running at http://localhost:${PORT}`);
  });
}
