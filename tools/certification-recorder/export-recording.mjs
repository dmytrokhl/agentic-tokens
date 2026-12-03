import { readFileSync } from "node:fs";
import { exportBrowserEvidence } from "../../server/certification-har.js";

const path = process.argv[2];
if (!path?.endsWith(".browser.jsonl")) throw new Error("Usage: node tools/certification-recorder/export-recording.mjs /absolute/path/recording.browser.jsonl");
const manifest = JSON.parse(readFileSync(path.replace(/\.browser\.jsonl$/, ".evidence.json"), "utf8"));
console.log(JSON.stringify(exportBrowserEvidence(path, manifest), null, 2));
