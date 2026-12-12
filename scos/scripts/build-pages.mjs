// The pages of this app are a placeholder: Superset itself is served by the sidecar. The platform wants
// a built directory holding heizen-app.json (the committed one, unchanged) and an index.html.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const out = new URL("../pages/dist/", import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(new URL("../heizen-app.json", import.meta.url), new URL("heizen-app.json", out));
cpSync(new URL("../pages/index.html", import.meta.url), new URL("index.html", out));
writeFileSync(new URL(".built", out), `${new Date().toISOString()}\n`);
