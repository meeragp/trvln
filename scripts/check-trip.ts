// Scores saved trips (see tripChecks.ts). Free: no AI calls, nothing deployed.
//
//   node scripts/check-trip.ts trip.json [more.json] [--asked="Huacachina, Amazon / Tambopata"] [--seconds=112] [--no-flight]
//
// Trips saved by test-route-local.ts --out=dir carry their own list and time in
// <trip>.meta.json. Exit code 1 when any check fails.
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { checkTrip, report } from "./tripChecks.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const files = args.filter(a => !a.startsWith("--") && !a.endsWith(".meta.json"));
if (!files.length) {
  console.error('Usage: node scripts/check-trip.ts trip.json [more.json] [--asked="A, B / other name for B"] [--seconds=112] [--no-flight]');
  process.exit(2);
}
let failed = false;
for (const file of files) {
  const side = file.replace(/\.json$/, ".meta.json");
  const meta = side !== file && existsSync(side) ? JSON.parse(readFileSync(side, "utf8")) : {};
  const seconds = flag("seconds");
  const checks = checkTrip(JSON.parse(readFileSync(file, "utf8")), {
    ...meta,
    ...(flag("asked") ? { asked: flag("asked")!.split(",").map(s => s.trim()).filter(Boolean) } : {}),
    ...(seconds ? { seconds: Number(seconds) } : {}),
    ...(args.includes("--no-flight") ? { noFlight: true } : {}),
  });
  failed ||= checks.some(c => c.status === "fail");
  console.log(report(file, checks) + "\n");
}
process.exit(failed ? 1 : 0);
