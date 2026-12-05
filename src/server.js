import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const API_BASE = (process.env.ALQURAN_API_BASE || "https://api.alquran.cloud/v1").replace(/\/$/, "");
const DEFAULT_RECITER = process.env.DEFAULT_RECITER || "ar.alafasy";
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 6 * 60 * 60 * 1000);
const CACHE_STALE_MS = Number(process.env.CACHE_STALE_MS || 24 * 60 * 60 * 1000);
const CACHE_MAX_ENTRIES = Number(process.env.CACHE_MAX_ENTRIES || 300);
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 12_000);

// Curated reciters. AlQuran Cloud editions use their official edition IDs.
// The-Quran-Project audio catalog supplies the additional reciters by numeric source ID.
const RECITERS = [
  { edition: "ar.alafasy", name: "Mishary Rashid Alafasy", provider: "alquran-cloud", style: "Murattal" },
  { edition: "ar.yasser", name: "Yasir Al-Dosari", provider: "quran-project", sourceId: 4, style: "Murattal" },
  { edition: "ar.nasser", name: "Nasser Al-Qatami", provider: "quran-project", sourceId: 3, style: "Murattal" },
  { edition: "ar.shatri", name: "Abu Bakr Al-Shatri", provider: "quran-project", sourceId: 2, style: "Murattal" },
  { edition: "ar.hani", name: "Hani Ar-Rifai", provider: "quran-project", sourceId: 5, style: "Murattal" },
  { edition: "ar.abdulbasit", name: "Abdul Basit Abdus Samad", provider: "everyayah", folder: "Abdul_Basit_Murattal_64kbps", style: "Murattal" },
  { edition: "ar.abdulbasitmujawwad", name: "Abdul Basit Abdus Samad", provider: "everyayah", folder: "Abdul_Basit_Mujawwad_128kbps", style: "Mujawwad" },
  { edition: "ar.husary", name: "Mahmoud Khalil Al-Husary", provider: "alquran-cloud", style: "Murattal" },
  { edition: "ar.minshawi", name: "Mohamed Siddiq Al-Minshawi", provider: "alquran-cloud", style: "Murattal" },
  { edition: "ar.minshawimujawwad", name: "Mohamed Siddiq Al-Minshawi", provider: "alquran-cloud", style: "Mujawwad" },
  { edition: "ar.sudais", name: "Abdul Rahman Al-Sudais", provider: "everyayah", folder: "Abdurrahmaan_As-Sudais_192kbps", style: "Murattal" },
  { edition: "ar.shuraim", name: "Saud Al-Shuraim", provider: "everyayah", folder: "Saood_ash-Shuraym_128kbps", style: "Murattal" },
  { edition: "ar.ajamy", audioEdition: "ar.ahmedajamy", name: "Ahmed Al-Ajmy", provider: "alquran-cloud", style: "Murattal" },
  { edition: "ar.hudhaify", name: "Ali Al-Hudhaify", provider: "alquran-cloud", style: "Murattal" },
  { edition: "ar.muhammadayoub", name: "Muhammad Ayyub", provider: "everyayah", folder: "Muhammad_Ayyoub_128kbps", style: "Murattal" },
  { edition: "ar.muhammadjibreel", name: "Muhammad Jibreel", provider: "alquran-cloud", style: "Murattal" }
];
const RECITER_BY_EDITION = new Map(RECITERS.map((reciter) => [reciter.edition, reciter]));
const QURAN_PROJECT_AUDIO_BASE = "https://the-quran-project.github.io/Quran-Audio/Data";
function quranProjectAudioUrl(reciter, surahNumber, ayahNumber) {
  return `${QURAN_PROJECT_AUDIO_BASE}/${reciter.sourceId}/${surahNumber}_${ayahNumber}.mp3`;
}
function everyAyahAudioUrl(reciter, surahNumber, ayahNumber) {
  const surah = String(surahNumber).padStart(3, "0");
  const ayah = String(ayahNumber).padStart(3, "0");
  return `https://everyayah.com/data/${reciter.folder}/${surah}${ayah}.mp3`;
}

// Quran text and audio metadata are public; native Android/iOS clients may not send an Origin.
const configuredOrigins = (process.env.CORS_ORIGINS || "*")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const corsOptions = {
  origin(origin, callback) {
    if (!origin || configuredOrigins.includes("*") || configuredOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  methods: ["GET", "HEAD", "OPTIONS"],
  allowedHeaders: ["Content-Type"],
  maxAge: 86400
};

app.disable("x-powered-by");
// Railway terminates TLS and forwards one proxy hop to this service.
app.set("trust proxy", 1);
app.use(helmet());
app.use(cors(corsOptions));
app.use(express.json({ limit: "32kb" }));

const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: Number(process.env.API_RATE_LIMIT || 120),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Codsiyo badan ayaa la diray. Fadlan wax yar sug." }
});
app.use("/api", apiLimiter);

const cache = new Map();
const inFlight = new Map();

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  const age = Date.now() - entry.createdAt;
  if (age > CACHE_TTL_MS + CACHE_STALE_MS) {
    cache.delete(key);
    return null;
  }
  return { data: entry.data, fresh: age <= CACHE_TTL_MS };
}

function cacheSet(key, data) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.delete(key);
  cache.set(key, { data, createdAt: Date.now() });
}

async function quranFetch(path) {
  const cached = cacheGet(path);
  if (cached?.fresh) return cached.data;
  if (inFlight.has(path)) return inFlight.get(path);

  const request = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const response = await fetch(`${API_BASE}${path}`, {
        signal: controller.signal,
        headers: { accept: "application/json" }
      });
      if (!response.ok) {
        const error = new Error("Quran data provider returned an error");
        error.status = 502;
        throw error;
      }
      const payload = await response.json();
      if (payload.code !== 200 || payload.data == null) {
        const error = new Error("Quran data provider returned an invalid response");
        error.status = 502;
        throw error;
      }
      cacheSet(path, payload.data);
      return payload.data;
    } catch (error) {
      if (cached) {
        console.warn("Using stale Quran cache after provider failure:", path);
        return cached.data;
      }
      if (error.name === "AbortError") {
        const timeoutError = new Error("Quran data provider timed out");
        timeoutError.status = 504;
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      inFlight.delete(path);
    }
  })();

  inFlight.set(path, request);
  return request;
}

function parseSurahNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 114) return null;
  return number;
}

function getReciter(value) {
  return RECITER_BY_EDITION.get(String(value || DEFAULT_RECITER)) || null;
}

app.get("/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, service: "quran-api-backend" });
});

app.get("/api/surahs", async (_req, res, next) => {
  try {
    const surahs = await quranFetch("/surah");
    res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    res.json({ count: surahs.length, surahs });
  } catch (error) { next(error); }
});

app.get("/api/surahs/:number", async (req, res, next) => {
  const number = parseSurahNumber(req.params.number);
  if (!number) return res.status(400).json({ error: "Surah number must be from 1 to 114" });
  try {
    const surah = await quranFetch(`/surah/${number}`);
    res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    res.json({ surah });
  } catch (error) { next(error); }
});

app.get("/api/surahs/:number/verses", async (req, res, next) => {
  const number = parseSurahNumber(req.params.number);
  if (!number) return res.status(400).json({ error: "Surah number must be from 1 to 114" });
  const reciter = getReciter(req.query.reciter);
  if (!reciter) return res.status(400).json({ error: "Unsupported reciter edition" });
  try {
    const arabic = await quranFetch(`/surah/${number}/quran-uthmani`);
    let audioByNumber;
    if (reciter.provider === "quran-project" || reciter.provider === "everyayah") {
      audioByNumber = new Map(arabic.ayahs.map((ayah) => [
        ayah.numberInSurah,
        (reciter.provider === "quran-project" ? quranProjectAudioUrl(reciter, number, ayah.numberInSurah) : everyAyahAudioUrl(reciter, number, ayah.numberInSurah))
      ]));
    } else {
      const audio = await quranFetch(`/surah/${number}/${encodeURIComponent(reciter.audioEdition || reciter.edition)}`);
      audioByNumber = new Map(audio.ayahs.map((ayah) => [ayah.numberInSurah, ayah.audio]));
    }
    const verses = arabic.ayahs.map((ayah) => ({
      number: ayah.numberInSurah,
      globalNumber: ayah.number,
      text: ayah.text,
      juz: ayah.juz,
      page: ayah.page,
      audioUrl: audioByNumber.get(ayah.numberInSurah) || null
    }));
    res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    res.json({
      surah: { number: arabic.number, name: arabic.name, englishName: arabic.englishName, numberOfAyahs: arabic.numberOfAyahs },
      reciter: reciter.edition,
      verses
    });
  } catch (error) { next(error); }
});

app.get("/api/reciters", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=1800");
  res.json({
    default: DEFAULT_RECITER,
    count: RECITERS.length,
    reciters: RECITERS.map(({ edition, name, style, provider }) => ({
      edition, name, style, provider, imageUrl: null
    }))
  });
});

app.get("/api/surahs/:number/audio", async (req, res, next) => {
  const number = parseSurahNumber(req.params.number);
  if (!number) return res.status(400).json({ error: "Surah number must be from 1 to 114" });
  const reciter = getReciter(req.query.reciter);
  if (!reciter) return res.status(400).json({ error: "Unsupported reciter edition" });
  try {
    const arabic = await quranFetch(`/surah/${number}/quran-uthmani`);
    let audioUrls;
    if (reciter.provider === "quran-project" || reciter.provider === "everyayah") {
      audioUrls = arabic.ayahs.map((ayah) => ({
        ayahNumber: ayah.numberInSurah,
        url: reciter.provider === "quran-project" ? quranProjectAudioUrl(reciter, number, ayah.numberInSurah) : everyAyahAudioUrl(reciter, number, ayah.numberInSurah)
      }));
    } else {
      const data = await quranFetch(`/surah/${number}/${encodeURIComponent(reciter.audioEdition || reciter.edition)}`);
      audioUrls = data.ayahs.map((ayah) => ({
        ayahNumber: ayah.numberInSurah,
        url: ayah.audio
      }));
    }
    res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    res.json({
      surahNumber: number,
      reciter: reciter.edition,
      audioUrls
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
    if (reciter.provider === "quran-project" || reciter.provider === "everyayah") {
      const ayah = await quranFetch(`/ayah/${number}/quran-uthmani`);
      const audioUrl = reciter.provider === "quran-project"
        ? quranProjectAudioUrl(reciter, ayah.surah.number, ayah.numberInSurah)
        : everyAyahAudioUrl(reciter, ayah.surah.number, ayah.numberInSurah);
      return res.redirect(302, audioUrl);
    }
    const data = await quranFetch(`/ayah/${number}/${encodeURIComponent(reciter.audioEdition || reciter.edition)}`);
    if (!data.audio) return res.status(404).json({ error: "Audio not found" });
    res.redirect(302, data.audio);
  } catch (error) { next(error); }
});

app.use((req, res) => res.status(404).json({ error: "Route not found" }));

app.use((error, _req, res, _next) => {
  console.error("Request failed:", error.message);
  const status = error.status === 504 ? 504 : 502;
  res.status(status).json({
    error: status === 504
      ? "Quran data provider timed out"
      : "Unable to retrieve Quran data right now"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Quran API listening on port ${PORT}`);
});
