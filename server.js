import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import dotenv from "dotenv";
import express from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { GoogleGenAI } from "@google/genai";
import { buildComparisonDocxBuffer, buildReviewDocxBuffer } from "./lib/docxBuilder.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

// Import internal pdf-parse runner directly to avoid v1.1.1's debug test-file bug in index.js
const pdfParse = require("pdf-parse/lib/pdf-parse.js");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const MIN_COMPARE_MS = 20 * 1000; // minimum 20 seconds
const MAX_COMPARE_MS = 30 * 1000; // maximum 30 seconds
const COMPARE_TIMEOUT_MS = 29500; // leave 500ms headroom to return HTTP response within 30s
const MAX_FILE_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB per file
const MAX_JSON_BODY_LIMIT = "1024mb"; // 1 GB text payload limit
const MIN_PAPERS = 2;
const MAX_PAPERS = 5;
const MAX_CHARS_PER_PAPER = 120000;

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
            description: "Core research problem or objective addressed, or 'Not mentioned'.",
          },
          methodology: {
            type: "string",
            description: "Methods, models, algorithms, or study design used, or 'Not mentioned'.",
          },
          dataset: {
            type: "string",
            description: "Dataset(s), sample size, or data sources used, or 'Not mentioned'.",
          },
          keyFindings: {
            type: "string",
            description: "Primary results and key findings reported, or 'Not mentioned'.",
          },
          strengths: {
            type: "string",
            description: "Notable strengths explicitly supported by the paper, or 'Not mentioned'.",
          },
          limitations: {
            type: "string",
            description: "Limitations stated in the paper, or 'Not mentioned'.",
          },
          futureWork: {
            type: "string",
            description: "Future research directions stated in the paper, or 'Not mentioned'.",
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
    similaritiesAndDifferences: {
      type: "string",
      description:
        "A concise, clearly written summary comparing the key similarities and key differences across the provided papers.",
    },
    researchGap: {
      type: "string",
      description:
        "A focused summary of the open research gaps revealed solely by comparing the provided papers (their stated limitations, missing angles, and future work).",
    },
  },
  required: ["papers", "similaritiesAndDifferences", "researchGap"],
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
  if (/timed out|aborted|aborterror/i.test(msg) || error?.name === "AbortError") {
    return {
      status: 504,
      message: "Comparison reached the 30-second maximum time limit. Please click Regenerate to try again.",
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

// Health & config status endpoint (never exposes secrets)
app.get("/api/health", (_req, res) => {
  const apiKey = (process.env.API_KEY || "").trim();
  res.json({
    ok: true,
    apiKeyConfigured: Boolean(apiKey && apiKey !== "your_api_key_here"),
    model: MODEL,
    limits: {
      maxFileSizeMb: 1024,
      maxFileSizeGb: 1,
      minPapers: MIN_PAPERS,
      maxPapers: MAX_PAPERS,
    },
  });
});

// Upload & extract PDF text endpoint
app.post("/api/extract-pdfs", (req, res) => {
  upload.array("files", MAX_PAPERS)(req, res, async (uploadErr) => {
    if (uploadErr) {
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

    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ error: "No PDF files were uploaded." });
    }

    const extracted = [];
    const errors = [];

    for (const file of files) {
      try {
        const fileBuffer = await fs.promises.readFile(file.path);
        // Copy into a standalone Uint8Array so pdf.js never reads past byteOffset on pooled Buffers
        const standalonePdfBytes = new Uint8Array(
          fileBuffer.buffer.slice(
            fileBuffer.byteOffset,
            fileBuffer.byteOffset + fileBuffer.byteLength
          )
        );
        const parsed = await pdfParse(standalonePdfBytes);
        const text = sanitizePaperText(parsed?.text || "");
        const nonSpaceLength = text.replace(/\s+/g, "").length;

        if (nonSpaceLength < 30) {
          errors.push(
            `"${file.originalname}" could not be read or appears to be a scanned image PDF with no selectable text. Try using the "Paste text / abstract" option.`
          );
          continue;
        }

        const wordCount = text.split(/\s+/).filter(Boolean).length;
        extracted.push({
          name: file.originalname,
          source: "pdf",
          sizeBytes: file.size,
          pages: parsed?.numpages || 0,
          wordCount,
          text,
        });
      } catch (err) {
        console.error(`PDF parse failed for ${file.originalname}:`, err.message);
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Compare 2-5 papers and return structured JSON (enforces 20s–30s total time)
app.post("/api/compare", aiLimiter, async (req, res) => {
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
Analyze and compare the following ${papers.length} research papers side by side.
For each paper, fill in every field strictly from the text provided for that paper.
If a field is not stated in that paper, write exactly "Not mentioned".
Keep cell values concise, informative, and scannable (1–4 sentences or short phrases).
Return the result strictly matching the requested JSON schema.

${formatPapersForPrompt(papers)}
`.trim();

    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const err = new Error("Comparison timed out after 30 seconds.");
        err.name = "AbortError";
        reject(err);
      }, COMPARE_TIMEOUT_MS);
    });

    let interaction;
    try {
      interaction = await Promise.race([
        ai.interactions.create({
          model: MODEL,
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
        }),
        timeoutPromise,
      ]);
    } finally {
      clearTimeout(timeoutId);
    }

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
      // Fallback: extract JSON object block if wrapped in fences
      const match = rawText.match(/\{[\s\S]*\}/);
      if (!match) {
        return res.status(502).json({
          error: "Could not parse the AI comparison response as JSON. Please click Regenerate.",
        });
      }
      parsed = JSON.parse(match[0]);
    }

    // Ensure every expected field exists with safe fallback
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

    // Enforce minimum 20 seconds total comparing time (capped strictly below 30s)
    const elapsed = Date.now() - startTime;
    const remainingMinMs = MIN_COMPARE_MS - elapsed;
    if (remainingMinMs > 0) {
      await sleep(Math.min(remainingMinMs, Math.max(0, MAX_COMPARE_MS - elapsed - 200)));
    }

    return res.json({
      comparison: {
        papers: normalizedPapers,
        similaritiesAndDifferences: String(parsed?.similaritiesAndDifferences || "Not mentioned"),
        researchGap: String(parsed?.researchGap || "Not mentioned"),
      },
      durationMs: Date.now() - startTime,
    });
  } catch (error) {
    console.error("Error in /api/compare:", error);
    const mapped = mapAiError(error);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

// Generate literature review text from papers (+ optional comparison context)
app.post("/api/review", aiLimiter, async (req, res) => {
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
Introduce the shared topic and scope of the ${papers.length} reviewed papers.

## Thematic Comparison
Group and compare the papers by shared themes, methodologies, datasets, and key findings (not just one isolated summary per paper). Include in-text citations.

## Research Gaps
Identify open gaps, limitations, and unresolved questions directly supported by the provided papers.

## Conclusion
Summarize the overall takeaway from these papers and what future work is suggested by them.

## References
List ONLY the ${papers.length} provided papers formatted cleanly in ${citationStyle.toUpperCase()} style.

PAPERS:
${formatPapersForPrompt(papers)}
`.trim();

    const interaction = await ai.interactions.create({
      model: MODEL,
      store: false,
      system_instruction: BASE_GROUNDING_RULES,
      generation_config: {
        thinking_level: "low",
      },
      input: prompt,
    });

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

// Catch-all for unknown /api routes
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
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
