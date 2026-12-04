const base = process.env.API_BASE_URL || "http://localhost:3000";

const health = await fetch(`${base}/health`);
if (!health.ok) throw new Error(`Health check failed: ${health.status}`);
const healthJson = await health.json();
if (healthJson.ok !== true) throw new Error("Unexpected health response");

const surahs = await fetch(`${base}/api/surahs`);
if (!surahs.ok) throw new Error(`Surah list failed: ${surahs.status}`);
const surahJson = await surahs.json();
if (!Array.isArray(surahJson.surahs) || surahJson.surahs.length !== 114) {
  throw new Error("Expected all 114 surahs");
}

console.log("Smoke tests passed");
