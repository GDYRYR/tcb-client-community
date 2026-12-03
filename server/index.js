require("dotenv").config();
const express = require("express");
const path = require("path");
const cors = require("cors");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const multer = require("multer");

// Ensure DB is initialized
require("./db");

const api = require("./routes/api");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use(cors({
  origin: process.env.PUBLIC_URL || true,
  credentials: true
}));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts, try again later" }
});
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

app.use("/api", api);

// Uploaded files
app.use("/uploads", express.static(path.join(__dirname, "..", "data", "uploads"), {
  maxAge: "1d",
  fallthrough: true
}));

// Frontend SPA
const publicDir = path.join(__dirname, "..", "public");
app.use(express.static(publicDir, { index: false }));

app.get("*", (req, res) => {
  if (req.path.startsWith("/api")) {
    return res.status(404).json({ error: "Not found" });
  }
  res.sendFile(path.join(publicDir, "index.html"));
});

app.use((err, _req, res, _next) => {
  console.error(err);
  if (err instanceof multer.MulterError || (err && err.message === "File type not allowed")) {
    return res.status(400).json({ error: err.message || "Upload error" });
  }
  res.status(500).json({ error: "Server error" });
});

app.listen(PORT, () => {
  console.log(`TCB Client Community listening on port ${PORT}`);
  console.log(`Public URL: ${process.env.PUBLIC_URL || "http://localhost:" + PORT}`);
});
