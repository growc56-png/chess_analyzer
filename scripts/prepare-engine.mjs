import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const source = join("node_modules", "stockfish", "bin");
const target = join("public", "engine");
const files = [
  "stockfish-19-lite-single.js",
  "stockfish-19-lite-single.wasm"
];

mkdirSync(target, { recursive: true });

for (const file of files) {
  const from = join(source, file);
  if (!existsSync(from)) {
    throw new Error(`Stockfish asset not found: ${from}`);
  }
  copyFileSync(from, join(target, file));
}

const licensePath = join("node_modules", "stockfish", "LICENSE");
if (existsSync(licensePath)) {
  copyFileSync(licensePath, join(target, "LICENSE"));
}

console.log("Prepared Stockfish 19 lite single-threaded engine.");
