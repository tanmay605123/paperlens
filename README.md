# PaperLens – Research Paper Comparison & Literature Review Generator

A simple, clean, single-page web application that lets students and researchers upload or paste **2–5 research papers** to generate:

1. **Side-by-Side Comparison Table** — Title, Authors and Year, Research Problem, Methodology, Dataset, Key Findings, Strengths, Limitations, and Future Work, followed by **Similarities and Differences** and **Research Gap** summaries.
2. **Auto-Generated Literature Review** — Well-structured review (Introduction, Thematic Comparison, Research Gaps, Conclusion, References) with selectable **length** (`short` / `medium` / `long`), **citation style** (`APA` / `IEEE`), and **tone** (`simple` / `academic`).

---

## Features

- **3-step guided workflow:** `1 Upload → 2 Compare → 3 Review`
- **Flexible paper input:** Drag-and-drop PDFs or paste raw text/abstracts (mix both up to 5 papers)
- **Grounded AI behavior:** Extracts information strictly from the provided papers, writes `"Not mentioned"` for missing details, and never invents citations or references
- **Structured comparison output:** Enforced JSON schema rendered into a responsive, sticky-header comparison table
- **Export & sharing:** Copy to clipboard, or download formatted **`.docx`** (Word) and **`.txt`** files for both comparisons and literature reviews
- **Regenerate & UX polish:** Regenerate buttons, loading spinners, clear error messages (oversized/unreadable PDFs, missing/invalid API key, rate limits), **Dark/Light mode toggle**, and full mobile responsiveness
- **Browser-first PDF reading + OCR fallback:** Extracts PDF text directly in the browser using self-hosted PDF.js (works with large PDFs even on Vercel), with server-side `pdfjs-dist` / `pdf-parse` and Gemini OCR fallbacks for tricky or scanned PDFs
- **Fast, reliable comparison:** Uses `gemini-3.5-flash-lite` (`thinking_level: "low"`) with a 55s timeout matching Vercel's 60s limit — no artificial waiting delay
- **Security built in:**
  - AI API calls happen strictly on the backend using `process.env.API_KEY`
  - `.env` is excluded via `.gitignore`
  - Security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`)
  - Rate limiting via `express-rate-limit` (80 general / 20 AI requests per 15 min per IP)
  - Safe DOM rendering (no raw `innerHTML` for AI output)

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | HTML5, CSS3 (custom properties, dark/light theme), Vanilla JavaScript |
| Backend | Node.js, Express 5 |
| AI SDK | `@google/genai` (Interactions API, default `gemini-3.5-flash-lite`) |
| PDF Extraction | `pdf-parse` + `multer` (temp files deleted immediately after parsing) |
| Document Export | `docx` |
| Hosting | Vercel (Serverless Functions + Static CDN) |

---

## Project Structure

```text
paperlens/
├── api/
│   └── index.js           # Vercel serverless entrypoint (exports Express app)
├── lib/
│   └── docxBuilder.js     # Generates formatted .docx files for reviews & comparisons
├── public/
│   ├── index.html         # Single-page 3-step UI
│   ├── styles.css         # Minimal white & blue design system + dark mode
│   └── app.js             # Interactions, safe rendering, copy/export helpers
├── server.js              # Express server, PDF extraction, rate limiting, AI routes
├── vercel.json            # Vercel routing, 60s max duration & pdf.js bundling
├── .env.example           # Environment variable template
├── .gitignore             # Excludes .env, node_modules, and .vercel
└── package.json
```

---

## Local Setup

1. **Clone the repository and install dependencies:**
   ```bash
   git clone https://github.com/tanmay605123/paperlens.git
   cd paperlens
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Set your Gemini API key in `.env`:
   ```env
   API_KEY=your_api_key_here
   ```

3. **Run the server:**
   ```bash
   npm start
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `API_KEY` | Yes | — | Gemini API key used strictly on the backend |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Override the Gemini model used for comparison and reviews |
| `PORT` | No | `3000` | Server port for local runs |

---

## Deployment on Vercel

1. Import this repository into Vercel (or run `vercel --prod`).
2. Add **`API_KEY`** in **Project Settings → Environment Variables** (never commit `.env`).
3. Deploy — `vercel.json` routes `/api/*` to the Express serverless function (`maxDuration: 60` and bundles `pdf-parse`'s `pdf.js` runtime) and serves `public/` from Vercel's CDN.

> **Upload Limit Note:**
> - PaperLens extracts text from PDFs **directly in your browser** using self-hosted PDF.js, so large PDFs (well over Vercel's 4.5 MB body limit) work smoothly both locally and on Vercel (trimmed to 120,000 characters per paper before calling the AI model).
> - If a PDF is a **scanned image-only PDF** (no selectable text), PaperLens automatically falls back to Gemini OCR on the server (up to **3.8 MB** per file on Vercel, **15 MB** locally).

---

## API Endpoints

- `GET /api/health` — Returns server status, configured model, and limits (never exposes keys)
- `POST /api/extract-pdfs` — Server fallback & Gemini OCR endpoint for scanned/image-only PDFs (pass `?ocr=1` to force OCR)
- `POST /api/compare` — Compares 2–5 papers and returns structured JSON (55s timeout)
- `POST /api/review` — Generates a formatted literature review in APA or IEEE style
- `POST /api/export-docx` — Generates and streams a `.docx` file for reviews or comparisons

---

## License

Built for educational and research purposes. Always verify extracted details and citations against original papers before academic submission.
