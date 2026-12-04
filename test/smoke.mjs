const base = (process.env.API_BASE_URL || "http://localhost:3000").replace(/\/$/, "");

async function request(path, expectedStatus = 200) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(20_000) });
  if (response.status !== expectedStatus) {
    const body = await response.text();
    throw new Error(`${path}: expected HTTP ${expectedStatus}, received ${response.status}: ${body.slice(0, 300)}`);
  }
  return response;
}

const health = await request("/health");
const healthJson = await health.json();
if (healthJson.ok !== true) throw new Error("Unexpected health response");

const surahsResponse = await request("/api/surahs");
const surahJson = await surahsResponse.json();
if (!Array.isArray(surahJson.surahs) || surahJson.surahs.length !== 114 || surahJson.count !== 114) {
  throw new Error("Expected all 114 surahs");
}
if (surahJson.surahs[0]?.number !== 1 || surahJson.surahs[113]?.number !== 114) {
  throw new Error("Surah numbering is incorrect");
}

const recitersResponse = await request("/api/reciters");
const recitersJson = await recitersResponse.json();
if (recitersJson.default !== "ar.alafasy" || !recitersJson.reciters.some((r) => r.edition === "ar.alafasy")) {
  throw new Error("Default reciter configuration is incorrect");
}

const firstSurah = await (await request("/api/surahs/1")).json();
if (firstSurah.surah?.number !== 1) throw new Error("Surah detail endpoint failed");

const versesResponse = await request("/api/surahs/1/verses?reciter=ar.alafasy");
const versesJson = await versesResponse.json();
if (versesJson.surah?.number !== 1 || versesJson.verses?.length !== 7) {
  throw new Error("Al-Fatiha should contain seven verses");
}
if (!versesJson.verses.every((ayah) => typeof ayah.text === "string" && ayah.text.length > 0)) {
  throw new Error("Arabic Uthmani verse text is missing");
}
if (!versesJson.verses.every((ayah) => typeof ayah.audioUrl === "string" && ayah.audioUrl.startsWith("http"))) {
  throw new Error("One or more ayah audio URLs are missing");
}

await request("/api/surahs/0", 400);
await request("/api/surahs/115/verses", 400);
await request("/api/surahs/1/verses?reciter=not-a-real-reciter", 400);
await request("/api/ayah/0/audio", 400);
await request("/not-a-real-route", 404);

console.log("Backend smoke tests passed: health, 114 surahs, reciters, Arabic verses, audio URLs, and validation.");
