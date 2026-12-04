# Quran API Backend

Node.js 20 + Express backend for the Quran listening app. It retrieves Quran text and recitation audio from AlQuran Cloud; audio is streamed from the provider and is not stored by this service.

## Run locally

```bash
npm install
cp .env.example .env
npm start
```

The service listens on `PORT` (default 3000).

## Endpoints

- `GET /health`
- `GET /api/surahs`
- `GET /api/surahs/:number` (1–114)
- `GET /api/surahs/:number/verses?reciter=ar.alafasy`
- `GET /api/reciters`
- `GET /api/surahs/:number/audio?reciter=ar.alafasy`
- `GET /api/ayah/:number/audio?reciter=ar.alafasy` (302 redirect to provider audio)

Default reciter: Mishary Rashid Alafasy (`ar.alafasy`).

## Deploy to Railway

1. Create a Railway project/service and connect this GitHub repository.
2. Set the service root directory to `/` (repository root).
3. Railway detects Node.js from `package.json`; start command is `npm start`.
4. Add a public domain in the service's Networking settings.
5. Set healthcheck path to `/health` if desired.
6. Deploy and test `https://YOUR-DOMAIN/health`.

No database is required for this API. No audio files are downloaded or stored.

## Data source

Quran text and audio metadata are requested from AlQuran Cloud API (`https://api.alquran.cloud/v1`). Please verify content and reciter edition availability before production release.
