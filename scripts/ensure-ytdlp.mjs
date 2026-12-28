import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";

const exeName = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
const binDir = path.join(process.cwd(), "bin");
const targetPath = path.join(binDir, exeName);
const bundledPath = path.join(process.cwd(), "node_modules", "youtube-dl-exec", "bin", exeName);

function hasPython3() {
  if (process.platform === "win32") return false;
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function isPythonScript(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
    fs.closeSync(fd);
    const header = buf.subarray(0, bytesRead).toString("utf8");
    return header.startsWith("#!") && header.toLowerCase().includes("python");
  } catch {
    return false;
  }
}

function isUsableBinary(filePath, pythonAvailable) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 100_000) return false;
    // Reject Python zipapp when python3 is absent (common in slim deploy containers)
    if (!pythonAvailable && isPythonScript(filePath)) return false;
    return true;
  } catch {
    return false;
  }
}

function findInPath(pythonAvailable) {
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isUsableBinary(candidate, pythonAvailable)) return candidate;
  }
  return null;
}

function pickDownloadUrl() {
  if (process.platform === "win32") {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
  }
  if (process.platform === "darwin") {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
  }
  // Always prefer standalone compiled Linux binaries so builds work even if the
  // production runtime container does not have python3 installed.
  if (process.arch === "arm64") {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64";
  }
  return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
}

async function ensureYtDlp() {
  const pythonAvailable = hasPython3();
  const isLinuxStandalone = process.platform === "linux" && isUsableBinary(targetPath, false) && !isPythonScript(targetPath);
  if (isLinuxStandalone) {
    console.log(`[ensure-ytdlp] Standalone binary ready at ${targetPath}`);
    return;
  }
  if (process.platform !== "linux" && isUsableBinary(targetPath, pythonAvailable)) {
    console.log(`[ensure-ytdlp] Ready at ${targetPath}`);
    return;
  }
  if (process.platform !== "linux" && isUsableBinary(bundledPath, pythonAvailable)) {
    console.log(`[ensure-ytdlp] Ready at ${bundledPath}`);
    return;
  }
  const sysBin = findInPath(false);
  if (sysBin && !isPythonScript(sysBin)) {
    console.log(`[ensure-ytdlp] Using standalone system binary at ${sysBin}`);
    return;
  }

  const downloadUrl = pickDownloadUrl();
  console.log(`[ensure-ytdlp] Downloading ${downloadUrl} -> ${targetPath}`);
  fs.mkdirSync(binDir, { recursive: true });

  const tmpPath = `${targetPath}.tmp-${process.pid}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);

  try {
    const res = await fetch(downloadUrl, {
      redirect: "follow",
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpPath));
    fs.renameSync(tmpPath, targetPath);
    if (process.platform !== "win32") {
      fs.chmodSync(targetPath, 0o755);
    }
    console.log(`[ensure-ytdlp] Installed standalone binary successfully at ${targetPath}`);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    console.warn(`[ensure-ytdlp] Warning: could not install yt-dlp automatically (${err?.message || err}). Server will retry at startup.`);
  } finally {
    clearTimeout(timer);
  }
}

ensureYtDlp();
