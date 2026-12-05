# Quraankayga Go API

A Go implementation of the existing Quran API. It preserves the current public HTTP contract so the mobile app can switch backends without rewriting its API integration.

## Run locally

```sh
go test ./...
go run .
```

The server listens on `PORT` (default `3000`).

## Environment

- `PORT`: HTTP port (default `3000`)
- `ALQURAN_API_BASE`: upstream Quran API base (default `https://api.alquran.cloud/v1`)
- `DEFAULT_RECITER`: default reciter edition (default `ar.alafasy`)
- `CACHE_TTL_MS`: fresh cache lifetime (default 21600000)
- `CACHE_STALE_MS`: stale cache fallback lifetime (default 86400000)
- `CACHE_MAX_ENTRIES`: maximum cached upstream responses (default 300)
- `UPSTREAM_TIMEOUT_MS`: upstream timeout (default 12000)
- `API_RATE_LIMIT`: requests per client IP per minute (default 120)
- `CORS_ORIGINS`: comma-separated allowed origins; empty or `*` permits all origins

## Endpoints

- `GET /health`
- `GET /api/surahs`
- `GET /api/surahs/:number`
- `GET /api/surahs/:number/verses?reciter=ar.alafasy`
- `GET /api/reciters`
- `GET /api/surahs/:number/audio?reciter=ar.alafasy`
- `GET /api/ayah/:number/audio?reciter=ar.alafasy`

The existing Node.js implementation remains on `main`. The Go implementation is developed on the `go-backend` branch until verified.
