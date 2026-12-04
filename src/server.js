import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const API_BASE = (process.env.ALQURAN_API_BASE || "https://api.alquran.cloud/v1").replace(/\/$/, "");
const DEFAULT_RECITER = process.env.DEFAULT_RECITER || "ar.alafasy";
const ALLOWED_RECITERS = new Set([
  "ar.alafasy",
  "ar.abdulsamad",
  "ar.husary",
  "ar.minshawi",
  "ar.muhammadayyoub",
  "ar.muhammadjibreel"
]);

app.disable("x-powered-by");
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "32kb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));

async function quranFetch(path) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      signal: controller.signal,
      headers: { accept: "application/json" }
    });
    if (!response.ok) {
      const error = new Error("Quran data provider returned an error");
      error.status = response.status;
      throw error;
    }
    const payload = await response.json();
    if (payload.code && payload.code !== 200) {
      const error = new Error(payload.status || "Quran data provider error");
      error.status = 502;
      throw error;
    }
    return payload.data;
  } finally {
    clearTimeout(timeout);
  }
}

function parseSurahNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 114) return null;
  return number;
}

function getReciter(value) {
  const edition = String(value || DEFAULT_RECITER);
  return ALLOWED_RECITERS.has(edition) ? edition : null;
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "quran-api-backend" });
});

app.get("/api/surahs", async (_req, res, next) => {
  try {
    const surahs = await quranFetch("/surah");
    res.json({ count: surahs.length, surahs });
  } catch (error) { next(error); }
});

app.get("/api/surahs/:number", async (req, res, next) => {
  const number = parseSurahNumber(req.params.number);
  if (!number) return res.status(400).json({ error: "Surah number must be from 1 to 114" });
  try {
    const surah = await quranFetch(`/surah/${number}`);
    res.json({ surah });
  } catch (error) { next(error); }
});

app.get("/api/surahs/:number/verses", async (req, res, next) => {
  const number = parseSurahNumber(req.params.number);
  if (!number) return res.status(400).json({ error: "Surah number must be from 1 to 114" });
  const reciter = getReciter(req.query.reciter);
  if (!reciter) return res.status(400).json({ error: "Unsupported reciter edition" });
  try {
    const [arabic, audio] = await Promise.all([
      quranFetch(`/surah/${number}/quran-uthmani`),
      quranFetch(`/surah/${number}/${encodeURIComponent(reciter)}`)
    ]);
    const audioByNumber = new Map(audio.ayahs.map((ayah) => [ayah.numberInSurah, ayah.audio]));
    const verses = arabic.ayahs.map((ayah) => ({
      number: ayah.numberInSurah,
      globalNumber: ayah.number,
      text: ayah.text,
      juz: ayah.juz,
      page: ayah.page,
      audioUrl: audioByNumber.get(ayah.numberInSurah) || null
    }));
    res.json({
      surah: { number: arabic.number, name: arabic.name, englishName: arabic.englishName, numberOfAyahs: arabic.numberOfAyahs },
      reciter,
      verses
    });
  } catch (error) { next(error); }
});

app.get("/api/reciters", (_req, res) => {
  res.json({
    default: DEFAULT_RECITER,
    reciters: [
      { edition: "ar.alafasy", name: "Mishary Rashid Alafasy" },
      { edition: "ar.abdulsamad", name: "Abdul Basit Abdus Samad" },
      { edition: "ar.husary", name: "Mahmoud Khalil Al-Husary" },
      { edition: "ar.minshawi", name: "Mohamed Siddiq Al-Minshawi" },
      { edition: "ar.muhammadayyoub", name: "Muhammad Ayyub" },
      { edition: "ar.muhammadjibreel", name: "Muhammad Jibreel" }
    ]
  });
});

app.get("/api/surahs/:number/audio", async (req, res, next) => {
  const number = parseSurahNumber(req.params.number);
  if (!number) return res.status(400).json({ error: "Surah number must be from 1 to 114" });
  const reciter = getReciter(req.query.reciter);
  if (!reciter) return res.status(400).json({ error: "Unsupported reciter edition" });
  try {
    const data = await quranFetch(`/surah/${number}/${encodeURIComponent(reciter)}`);
    res.json({
      surahNumber: number,
      reciter,
      audioUrls: data.ayahs.map((ayah) => ({
        ayahNumber: ayah.numberInSurah,
        url: ayah.audio
      }))
    });
  } catch (error) { next(error); }
});

app.get("/api/ayah/:number/audio", async (req, res, next) => {
  const number = Number(req.params.number);
  if (!Number.isInteger(number) || number < 1 || number > 6236) {
    return res.status(400).json({ error: "Ayah number must be from 1 to 6236" });
  }
  const reciter = getReciter(req.query.reciter);
  if (!reciter) return res.status(400).json({ error: "Unsupported reciter edition" });
  try {
    const data = await quranFetch(`/ayah/${number}/${encodeURIComponent(reciter)}`);
    if (!data.audio) return res.status(404).json({ error: "Audio not found" });
    res.redirect(302, data.audio);
  } catch (error) { next(error); }
});

app.use((req, res) => res.status(404).json({ error: "Route not found" }));

app.use((error, _req, res, _next) => {
  console.error(error);
  const status = error.name === "AbortError" ? 504 : (error.status && error.status >= 400 && error.status < 600 ? error.status : 502);
  res.status(status).json({
    error: status === 504 ? "Quran data provider timed out" : "Unable to retrieve Quran data right now"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Quran API listening on port ${PORT}`);
});
