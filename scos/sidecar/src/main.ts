import { startAdapter } from "./adapter/server";
import { config } from "./config";
import { engine } from "./engine";
import { syncMembersSoon } from "./members";
import { reapplyPermissions } from "./provision";
import { startProxy } from "./proxy";
import { loadState, orgs } from "./state";

const reapply = (attempt = 1): void => {
	reapplyPermissions().catch((error) => {
		if (attempt >= 20) return console.error("permissions not reapplied", error);
		setTimeout(() => reapply(attempt + 1), 15_000);
	});
};

async function main() {
	await loadState();
	startAdapter(engine, config.adapterPort);
	startProxy(config.port);
	reapply();
	for (const [slug] of orgs.all()) syncMembersSoon(slug, true);
}
main().catch((error) => {
	console.error("sidecar did not start", error);
	process.exit(1);
});
console.log(
	`superset sidecar: proxy :${config.port}, adapter :${config.adapterPort}, superset ${config.supersetUrl}`,
);
