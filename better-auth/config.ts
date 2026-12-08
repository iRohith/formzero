import fs from "fs";
import path from "path";
import { betterAuth } from "better-auth";
import Database from "better-sqlite3";

const d1Dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
const wranglerDbFile = fs.readdirSync(d1Dir).find((file) => file.endsWith(".sqlite"));
if (!wranglerDbFile) {
	throw new Error(`No local D1 database found in ${d1Dir}. Run "pnpm run migrate" first.`);
}
const wranglerDbPath = path.join(d1Dir, wranglerDbFile);

export const auth = betterAuth({
	database: new Database(wranglerDbPath),
});