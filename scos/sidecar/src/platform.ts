import { createSharedBackend } from "@heizen-ontology/sdk/server";
import { config, HEIZEN_APP_ID, secrets } from "./config";

export const backend = createSharedBackend({
	apiUrl: config.apiUrl,
	appId: HEIZEN_APP_ID,
	backendSecret: secrets.backendSecret,
	webhookSecret: secrets.webhookSecret,
});

export type Acting = ReturnType<typeof backend.onBehalfOf>;
