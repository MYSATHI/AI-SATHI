require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const Database = require("better-sqlite3");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const { PDFDocument } = require("pdf-lib");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("Set JWT_SECRET to a random value at least 32 characters long in .env");
  process.exit(1);
}
const dataDir = path.resolve(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(process.env.DATABASE_FILE || path.join(dataDir, "ai-sathi.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT 'New chat',
    messages_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    feature TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);
const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD || "";
if (adminEmail && adminPassword && adminPassword.length >= 12) {
  const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(adminEmail);
  if (!exists) {
    const hash = bcrypt.hashSync(adminPassword, 12);
    db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,'admin')")
      .run("AI SATHI Admin", adminEmail, hash);
    console.log("Initial admin account created. Change its password after first login.");
  }
} else {
  console.warn("Admin not bootstrapped. Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ chars) in .env before first start.");
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "..", "public")));
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const aiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 8 } });

function makeToken(user) {
  return jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: "7d" });
}
function setAuthCookie(res, token) {
  res.cookie("ai_sathi_session", token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "strict", maxAge: 7 * 24 * 60 * 60 * 1000, path: "/"
  });
}
function auth(req, res, next) {
  try {
    const token = req.cookies.ai_sathi_session;
    if (!token) return res.status(401).json({ error: "Please log in first." });
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch { return res.status(401).json({ error: "Session expired. Please log in again." }); }
}
function adminOnly(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin access required." });
  next();
}
function logUsage(userId, feature) {
  db.prepare("INSERT INTO usage_logs (user_id,feature) VALUES (?,?)").run(userId || null, feature);
}

app.get("/api/health", (_req, res) => res.json({ status: "ok", app: "AI SATHI", version: "1.0.0" }));
app.post("/api/auth/register", authLimiter, async (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 60);
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10) {
    return res.status(400).json({ error: "Enter a valid name/email and password of at least 10 characters." });
  }
  try {
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare("INSERT INTO users (name,email,password_hash) VALUES (?,?,?)").run(name, email, hash);
    const user = { id: Number(info.lastInsertRowid), role: "user" };
    setAuthCookie(res, makeToken(user));
    res.json({ user: { id: user.id, name, email, role: "user" } });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ error: "This email is already registered." });
    res.status(500).json({ error: "Could not create account." });
  }
});
app.post("/api/auth/login", authLimiter, async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: "Incorrect email or password." });
  setAuthCookie(res, makeToken(user));
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});
app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie("ai_sathi_session", { path: "/" });
  res.json({ ok: true });
});
app.get("/api/me", auth, (req, res) => {
  const user = db.prepare("SELECT id,name,email,role,created_at FROM users WHERE id = ?").get(req.user.id);
  if (!user) return res.status(401).json({ error: "Account not found." });
  res.json({ user });
});

app.post("/api/chat", auth, aiLimiter, async (req, res) => {
  const prompt = String(req.body.message || "").trim();
  if (!prompt || prompt.length > 12000) return res.status(400).json({ error: "Message must be between 1 and 12,000 characters." });
  if (!process.env.AI_API_KEY || !process.env.AI_API_URL) return res.status(503).json({ error: "AI chat is not configured yet. Add AI_API_KEY in your private .env file." });
  try {
    const response = await fetch(process.env.AI_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${process.env.AI_API_KEY}` },
      body: JSON.stringify({
        model: process.env.AI_MODEL || "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: "You are AI SATHI, a helpful, accurate, safe assistant. Reply in the user's language." },
          { role: "user", content: prompt }
        ],
        temperature: 0.7,
        max_tokens: 1800
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return res.status(response.status === 429 ? 429 : 502).json({ error: data.error?.message || "AI provider request failed. Check provider limits and settings." });
    const answer = data.choices?.[0]?.message?.content;
    if (!answer) return res.status(502).json({ error: "AI provider returned an empty response." });
    logUsage(req.user.id, "chat");
    res.json({ answer });
  } catch (e) {
    res.status(502).json({ error: "Could not connect to the AI provider." });
  }
});

app.post("/api/image", auth, aiLimiter, async (req, res) => {
  const prompt = String(req.body.prompt || "").trim();
  if (!prompt || prompt.length > 2000) return res.status(400).json({ error: "Enter an image prompt (up to 2,000 characters)." });
  if (!process.env.IMAGE_API_URL || !process.env.IMAGE_API_KEY) return res.status(503).json({ error: "Image generation is not configured. Add a compatible image API URL and key in .env." });
  try {
    const response = await fetch(process.env.IMAGE_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${process.env.IMAGE_API_KEY}` },
      body: JSON.stringify({ model: process.env.IMAGE_MODEL || undefined, prompt, n: 1, size: "1024x1024" })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return res.status(response.status === 429 ? 429 : 502).json({ error: data.error?.message || "Image provider request failed." });
    const image = data.data?.[0]?.url || (data.data?.[0]?.b64_json ? `data:image/png;base64,${data.data[0].b64_json}` : null);
    if (!image) return res.status(502).json({ error: "Provider response did not contain an image URL or base64 image." });
    logUsage(req.user.id, "image");
    res.json({ image });
  } catch { res.status(502).json({ error: "Could not connect to image provider." }); }
});

app.get("/api/chats", auth, (req, res) => {
  const chats = db.prepare("SELECT id,title,created_at,updated_at FROM chats WHERE user_id=? ORDER BY updated_at DESC LIMIT 50").all(req.user.id);
  res.json({ chats });
});
app.get("/api/chats/:id", auth, (req, res) => {
  const chat = db.prepare("SELECT * FROM chats WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  if (!chat) return res.status(404).json({ error: "Chat not found." });
  res.json({ chat: { ...chat, messages: JSON.parse(chat.messages_json) } });
});
app.post("/api/chats", auth, (req, res) => {
  const title = String(req.body.title || "New chat").trim().slice(0, 100);
  const info = db.prepare("INSERT INTO chats (user_id,title) VALUES (?,?)").run(req.user.id, title || "New chat");
  res.json({ id: Number(info.lastInsertRowid) });
});
app.put("/api/chats/:id", auth, (req, res) => {
  const messages = Array.isArray(req.body.messages) ? req.body.messages.slice(-80) : [];
  const safe = messages.map(m => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 12000) }));
  const title = String(req.body.title || "New chat").trim().slice(0, 100);
  const result = db.prepare("UPDATE chats SET title=?,messages_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?")
    .run(title || "New chat", JSON.stringify(safe), Number(req.params.id), req.user.id);
  if (!result.changes) return res.status(404).json({ error: "Chat not found." });
  res.json({ ok: true });
});
app.delete("/api/chats/:id", auth, (req, res) => {
  db.prepare("DELETE FROM chats WHERE id=? AND user_id=?").run(Number(req.params.id), req.user.id);
  res.json({ ok: true });
});

app.post("/api/pdf/merge", auth, upload.array("files", 8), async (req, res) => {
  try {
    if (!req.files || req.files.length < 2) return res.status(400).json({ error: "Choose at least two PDF files." });
    const merged = await PDFDocument.create();
    for (const file of req.files) {
      if (file.mimetype !== "application/pdf" && !file.originalname.toLowerCase().endsWith(".pdf")) continue;
      const pdf = await PDFDocument.load(file.buffer);
      const pages = await merged.copyPages(pdf, pdf.getPageIndices());
      pages.forEach(page => merged.addPage(page));
    }
    if (!merged.getPageCount()) return res.status(400).json({ error: "No valid PDF files found." });
    const bytes = await merged.save();
    logUsage(req.user.id, "pdf-merge");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="ai-sathi-merged.pdf"');
    res.send(Buffer.from(bytes));
  } catch { res.status(400).json({ error: "Could not merge these PDFs. Check that files are valid and not password-protected." }); }
});
app.post("/api/pdf/split", auth, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Choose a PDF file." });
    const pdf = await PDFDocument.load(req.file.buffer);
    const page = Number(req.body.page);
    if (!Number.isInteger(page) || page < 1 || page > pdf.getPageCount()) return res.status(400).json({ error: `Enter a page number from 1 to ${pdf.getPageCount()}.` });
    const out = await PDFDocument.create();
    const [copied] = await out.copyPages(pdf, [page - 1]);
    out.addPage(copied);
    const bytes = await out.save();
    logUsage(req.user.id, "pdf-split");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="ai-sathi-page.pdf"');
    res.send(Buffer.from(bytes));
  } catch { res.status(400).json({ error: "Could not split this PDF." }); }
});

app.get("/api/admin/stats", auth, adminOnly, (_req, res) => {
  const users = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  const chats = db.prepare("SELECT COUNT(*) AS count FROM chats").get().count;
  const usage = db.prepare("SELECT feature,COUNT(*) AS count FROM usage_logs GROUP BY feature ORDER BY count DESC").all();
  const recent = db.prepare("SELECT id,name,email,role,created_at FROM users ORDER BY id DESC LIMIT 50").all();
  res.json({ users, chats, usage, recent });
});
app.patch("/api/admin/users/:id/role", auth, adminOnly, (req, res) => {
  const role = req.body.role === "admin" ? "admin" : "user";
  if (Number(req.params.id) === req.user.id && role !== "admin") return res.status(400).json({ error: "You cannot remove your own admin role here." });
  const result = db.prepare("UPDATE users SET role=? WHERE id=?").run(role, Number(req.params.id));
  if (!result.changes) return res.status(404).json({ error: "User not found." });
  res.json({ ok: true });
});
app.delete("/api/admin/users/:id", auth, adminOnly, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: "You cannot delete your own account." });
  db.prepare("DELETE FROM chats WHERE user_id=?").run(id);
  db.prepare("DELETE FROM users WHERE id=?").run(id);
  res.json({ ok: true });
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "..", "public", "index.html")));
app.listen(PORT, () => console.log(`AI SATHI is running at http://localhost:${PORT}`));
