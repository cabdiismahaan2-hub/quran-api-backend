const base = (process.env.API_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const timeout = (ms = 20000) => AbortSignal.timeout(ms);

async function getJson(path) {
  const response = await fetch(`${base}${path}`, { signal: timeout() });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

const { reciters, default: defaultEdition } = await getJson("/api/reciters");
if (!Array.isArray(reciters) || reciters.length !== 16) {
  throw new Error(`Expected 16 reciters, received ${reciters?.length ?? 0}`);
}

const catalogResponse = await fetch("https://api.alquran.cloud/v1/edition?format=audio&language=ar&type=versebyverse", { signal: timeout(25000) });
const catalogPayload = catalogResponse.ok ? await catalogResponse.json() : null;
const catalog = catalogPayload?.data ?? [];
console.log("Matching upstream audio editions for currently missing reciters:");
for (const term of ["abdulbasit", "sudais", "shuraim", "ajamy", "muhammadayoub"]) {
  const matches = catalog.filter((item) => `${item.identifier} ${item.englishName} ${item.name}`.toLowerCase().includes(term));
  console.log(`  ${term}: ${matches.map((item) => item.identifier).join(", ") || "no match"}`);
}


const candidateFolders = {
  "Abdul_Basit_Murattal_64kbps": "Abdul Basit Murattal",
  "Abdul_Basit_Mujawwad_128kbps": "Abdul Basit Mujawwad",
  "Abdurrahmaan_As-Sudais_192kbps": "Al-Sudais",
  "Saood_ash-Shuraym_128kbps": "Al-Shuraim",
  "Muhammad_Ayyoub_128kbps": "Muhammad Ayyub"
};
console.log("\\nProbing EveryAyah candidate folders:");
for (const [folder, label] of Object.entries(candidateFolders)) {
  const candidate = `https://everyayah.com/data/${folder}/001001.mp3`;
  try {
    const response = await fetch(candidate, { headers: { Range: "bytes=0-2047" }, signal: timeout(20000) });
    const reader = response.body?.getReader();
    const { value, done } = reader ? await reader.read() : { value: null, done: true };
    await reader?.cancel().catch(() => {});
    const type = response.headers.get("content-type") || "unknown";
    console.log(`  ${label}: HTTP ${response.status}, ${value?.byteLength ?? 0} bytes, ${type}`);
  } catch (error) {
    console.log(`  ${label}: ERROR ${error?.message || error}`);
  }
}

const results = [];
for (const reciter of reciters) {
  let url = "";
  try {
    const verses = await getJson(`/api/surahs/1/verses?reciter=${encodeURIComponent(reciter.edition)}`);
    if (verses.reciter !== reciter.edition || !Array.isArray(verses.verses) || verses.verses.length !== 7) {
      throw new Error("API returned an incomplete Al-Fatiha audio list");
    }
    url = verses.verses[0]?.audioUrl;
    if (typeof url !== "string" || !/^https:\/\//.test(url)) {
      throw new Error("First ayah has no HTTPS audio URL");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    let response;
    try {
      response = await fetch(url, {
        headers: { Range: "bytes=0-16383", Accept: "audio/*,*/*;q=0.8" },
        signal: controller.signal
      });
      if (!(response.ok || response.status === 206)) {
        throw new Error(`Audio host returned HTTP ${response.status}`);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Audio host returned an empty response body");
      const { value, done } = await reader.read();
      await reader.cancel().catch(() => {});
      if (done || !value || value.byteLength < 128) {
        throw new Error("Audio response contained too few bytes to identify a playable file");
      }
      const contentType = response.headers.get("content-type") || "unknown";
      if (/text\/html|application\/json/i.test(contentType)) {
        throw new Error(`Audio URL returned non-audio content-type: ${contentType}`);
      }
      results.push({ edition: reciter.edition, name: reciter.name, status: "PASS", http: response.status, bytes: value.byteLength, contentType, url });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    results.push({ edition: reciter.edition, name: reciter.name, status: "FAIL", error: error?.message || String(error), url });
  }
}

for (const result of results) {
  console.log(`${result.status} | ${result.name} (${result.edition}) | ${result.http ?? result.error} | ${result.bytes ?? 0} bytes | ${result.contentType ?? ""}`);
}
const passed = results.filter((r) => r.status === "PASS").length;
const failed = results.length - passed;
console.log(`\nAudio source audit: ${passed}/${results.length} passed, ${failed} failed. Default: ${defaultEdition}`);
if (failed) process.exitCode = 1;
