# Quran API Backend

Node.js 20 + Express backend for the Qur'aankayga Quran app. It retrieves authentic Uthmani Quran text and recitation audio URLs from AlQuran Cloud and The-Quran-Project audio catalog. Audio files are streamed from their providers; this service does not store audio.

## Run locally

```bash
npm install
cp .env.example .env
npm start
```

The service listens on `PORT` (default 3000).

## Endpoints

- `GET /health`
- `GET /api/surahs` — all 114 surahs
- `GET /api/surahs/:number` — one surah (1–114)
- `GET /api/surahs/:number/verses?reciter=ar.alafasy` — Uthmani Arabic text and per-ayah audio URLs
- `GET /api/reciters`
- `GET /api/surahs/:number/audio?reciter=ar.alafasy`
- `GET /api/ayah/:number/audio?reciter=ar.alafasy` — 302 redirect to the provider audio URL

Default reciter: Mishary Rashid Alafasy (`ar.alafasy`). The curated list includes Mishary Alafasy, Yasir Al-Dosari, Nasser Al-Qatami, Abu Bakr Al-Shatri, Hani Ar-Rifai, Abdul Basit, Al-Husary, Al-Minshawi, Al-Sudais, Saud Al-Shuraim, Ahmed Al-Ajmy, Ali Al-Hudhaify, Muhammad Ayyub, and Muhammad Jibreel. Exact edition IDs and provider fields are returned by `/api/reciters`.

Yasir Al-Dosari, Nasser Al-Qatami, Abu Bakr Al-Shatri, and Hani Ar-Rifai use The-Quran-Project's published per-ayah audio catalog. Other reciters use AlQuran Cloud edition identifiers. `imageUrl` is currently `null` until a verified portrait source is added; clients should show an initials/avatar fallback rather than inventing a photograph.

## Reliability and security

- In-memory cache for Quran text and audio metadata, with stale-cache fallback if the upstream provider temporarily fails.
- Concurrent requests for the same upstream resource share one request.
- Bounded cache size to prevent unbounded memory growth.
- API rate limiting and Helmet security headers.
- CORS can be restricted with `CORS_ORIGINS` (comma-separated exact origins). The default `*` supports native mobile apps and public clients; CORS is not an authentication mechanism.
- Upstream request timeout and generic client-facing error messages.
- Railway proxy trust is configured for one proxy hop.

Cache is held in process memory. It is cleared when the service restarts and is not shared across multiple instances.

## Environment variables

See `.env.example`. Important options:

- `DEFAULT_RECITER`: default audio edition.
- `CORS_ORIGINS`: comma-separated browser origins, or `*`.
- `API_RATE_LIMIT`: requests per minute per client IP.
- `UPSTREAM_TIMEOUT_MS`: timeout for AlQuran Cloud requests.
- `CACHE_TTL_MS`, `CACHE_STALE_MS`, `CACHE_MAX_ENTRIES`: cache lifetime and size.

## Tests

```bash
npm test
```

Set `API_BASE_URL` to the deployed API URL to run the smoke tests against Railway, for example:

```bash
API_BASE_URL=https://YOUR-DOMAIN npm test
```

The smoke tests check health, all 114 surahs, expanded reciter metadata, Al-Fatiha Arabic/audio mapping for Alafasy and Yasir Al-Dosari, and invalid request handling.

## Deploy to Railway

1. Connect this GitHub repository to a Railway service.
2. Set the service root directory to `/` (repository root).
3. Railway detects Node.js from `package.json`; start command is `npm start`.
4. Add a public domain in the service's Networking settings.
5. Set healthcheck path to `/health` if desired.
6. Deploy and test `https://YOUR-DOMAIN/health`.

No database is required for this API.

## Data source

Quran text and AlQuran Cloud reciter metadata are requested from `https://api.alquran.cloud/v1`. Additional per-ayah audio links are mapped from The-Quran-Project's documented reciter catalog. See upstream documentation: https://legacy.alquran.cloud/api, https://legacy.alquran.cloud/cdn, and https://quranapi.pages.dev/getting-started/audio-recitation.


GitHub Actions runs the backend smoke tests on every push to `main` and can also be started manually from the Actions tab.
