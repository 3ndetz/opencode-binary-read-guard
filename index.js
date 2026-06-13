/**
 * opencode-binary-read-guard
 *
 * A tiny opencode plugin that stops the model from `read`-ing RAW BINARY files.
 *
 * WHY: opencode's `read` tool on a binary (png/jpg/pdf/zip/mp4/…) feeds the raw bytes
 * (often base64) into the model context. On a TEXT-only model that's pure waste — the model
 * can't see an image anyway — and on ANY model a large binary blows up the context window,
 * which routinely HANGS or OOM-CRASHES opencode (especially headless / server runs).
 *
 * WHAT IT DOES: hooks `tool.execute.before` and transparently REDIRECTS the read:
 *   • images (png/jpg/gif/webp/…) -> a short TEXT note: "binary image, use a multimodal tool"
 *   • pdf                          -> timeout-bounded `pdftotext` extraction (returns TEXT)
 *   • other binaries (mp4/zip/jar/so/woff/…) -> a short TEXT note: "binary, use the right tool"
 * Plain text files pass through untouched. Redirect targets are written INSIDE the project
 * (.opencode/.binguard) so the redirected read needs no extra approval.
 *
 * INSTALL: see README. Drop this file into `.opencode/plugin/` of your project, or add the
 * package to the `plugin` array in your `opencode.json`.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"

const IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "ico", "avif", "heic", "svg"])
const BIN = new Set([
  "mp4", "webm", "mkv", "mov", "avi", "flv", "wmv", "m4v",
  "mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "weba",
  "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar", "zst",
  "jar", "war", "class", "bin", "dat", "exe", "dll", "so", "dylib", "wasm", "o", "a",
  "woff", "woff2", "ttf", "otf", "eot",
  "psd", "ai", "sketch", "blend", "fbx", "glb", "gltf",
  "sqlite", "sqlite3", "db", "mdb", "parquet", "npy", "npz", "pyc", "pdb",
])

const imageNote = (abs) =>
  `[binary-read-guard] "${abs}" is a BINARY IMAGE — it was NOT read as text.\n` +
  `Reading a raw image into the context wastes tokens (a text model can't see it) and can ` +
  `OOM/crash opencode. To understand an image, use a MULTIMODAL model or a dedicated vision/` +
  `describe tool that returns text. Do not read the raw file.`

const binNote = (abs, ext) =>
  `[binary-read-guard] "${abs}" is a BINARY FILE (.${ext}) — it was NOT read as text.\n` +
  `Raw binaries bloat the context and can OOM/crash opencode. Extract what you need with the ` +
  `right tool instead (e.g. python for data, ffmpeg/ffprobe for audio/video, unzip for archives) ` +
  `and read the resulting TEXT.`

export const BinaryReadGuard = async ({ $, directory }) => {
  const dir = directory || process.cwd()
  const CACHE = `${dir}/.opencode/.binguard`
  const ensure = () => { try { mkdirSync(CACHE, { recursive: true }) } catch (_) {} }
  const note = (abs, body) => {
    ensure()
    const key = createHash("sha1").update(abs).digest("hex").slice(0, 16)
    const p = `${CACHE}/${key}.txt`
    try { writeFileSync(p, body) } catch (_) {}
    return p
  }
  return {
    "tool.execute.before": async (input, output) => {
      try {
        const tool = input && input.tool
        const fp = output && output.args && output.args.filePath
        if (tool !== "read" || !fp) return
        const s = String(fp)
        const ext = (s.includes(".") ? s.split(".").pop() : "").toLowerCase()
        const abs = s.startsWith("/") ? s : `${dir}/${s}`

        if (IMG.has(ext)) {
          output.args.filePath = note(abs, imageNote(abs))
          return
        }
        if (ext === "pdf") {
          ensure()
          const key = createHash("sha1").update(abs).digest("hex").slice(0, 16)
          const txt = `${CACHE}/${key}.pdf.txt`
          if (!existsSync(txt)) {
            await $`timeout 60 pdftotext -layout ${abs} ${txt}`.quiet().catch(() => {})
            try {
              const body = existsSync(txt)
                ? await Bun.file(txt).text()
                : "[binary-read-guard] pdftotext produced no output (not installed, empty, or timed out)."
              await Bun.write(txt, `[binary-read-guard] text extracted from PDF ${abs}:]\n\n` + body)
            } catch (_) {}
          }
          output.args.filePath = txt
          return
        }
        if (BIN.has(ext)) {
          output.args.filePath = note(abs, binNote(abs, ext))
          return
        }
      } catch (_) { /* never break the run */ }
    },
  }
}

export default BinaryReadGuard
