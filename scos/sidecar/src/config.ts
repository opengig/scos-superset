import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";

loadEnv({ path: resolve(__dirname, "../../../../.env") });

const str = (name: string, fallback = "") => process.env[name] ?? fallback;
const environment = str("NODE_ENV", "development");

export const APP_ID = "app_superset";
export const APP_SLUG = str("SUPERSET_APP_SLUG", "scos-superset");

const builtinAppsKey = () => {
	const configured = str("BUILTIN_APPS_KEY");
	if (configured) return configured;
	if (environment === "production") {
		throw new Error("BUILTIN_APPS_KEY is required in production.");
	}
	return "dev-only-builtin-apps-key";
};

const hmac = (purpose: string) =>
	createHmac("sha256", builtinAppsKey()).update(`${APP_ID}:${purpose}`);
const mac = (purpose: string) => hmac(purpose).digest("base64url");

/**
 * On the Apps Platform the app's id and Heizen's secrets are the platform's: `HEIZEN_APP_ID`,
 * `HEIZEN_BACKEND_SECRET` and `HEIZEN_WEBHOOK_SECRET`. Without them (local runs, the built-in
 * app) they are derived from `BUILTIN_APPS_KEY`, as the data plane derives them.
 */
export const HEIZEN_APP_ID = str("HEIZEN_APP_ID", APP_ID);

export const secrets = {
	backendSecret: str("HEIZEN_BACKEND_SECRET") || `hx_bs_${mac("backend")}`,
	webhookSecret: str("HEIZEN_WEBHOOK_SECRET") || `whsec_${mac("webhook")}`,
};

/** `superset/superset_config.py` derives the same values from the same key; keep the two equal. */
export const derive = (purpose: string) => mac(`derived:${purpose}`);

export const deriveId = (purpose: string) =>
	hmac(`id:${purpose}`).digest("hex").slice(0, 32);

const url = (name: string, fallback: string) =>
	str(name, fallback).replace(/\/+$/, "");

export const config = {
	port: Number(str("SUPERSET_PORT", "3031")),
	adapterPort: Number(str("SUPERSET_ADAPTER_PORT", "5452")),
	adapterHost: str("SUPERSET_ADAPTER_HOST", "sidecar"),
	supersetUrl: url("SUPERSET_URL", "http://superset:8088"),
	mcpUrl: url("SUPERSET_MCP_URL", "http://superset:5008"),
	adminUser: str("SUPERSET_ADMIN_USER", "sidecar"),
	stateFile: str("SUPERSET_STATE_FILE", ".superset-state.json"),
	/** The app's own Postgres on the Apps Platform; unset for local runs, which use the file. */
	databaseUrl: str("DATABASE_URL"),
	apiUrl: url("API_URL", str("HEIZEN_API_URL", "http://localhost:8000")),
	consoleUrl: url("APP_URL", "http://localhost:3000"),
};
