export const bridgeScript = (consoleOrigin: string) => `(() => {
	const origin = ${JSON.stringify(consoleOrigin)};
	const post = (type) => parent.postMessage({ v: 1, type }, origin);
	let timer;
	let signedIn = false;
	// Superset opens many of its own pages (Create chart, dataset links, SQL Lab) in a new tab, which would
	// leave the frame. Pages of this origin stay in it; other sites keep their tab.
	const mine = (url) => {
		try {
			return new URL(url, location.href).origin === location.origin;
		} catch {
			return false;
		}
	};
	const nativeOpen = window.open.bind(window);
	window.open = (url, name, features) => {
		if (url && mine(url) && (!name || name === "_blank")) {
			location.assign(url);
			return null;
		}
		return nativeOpen(url, name, features);
	};
	document.addEventListener(
		"click",
		(event) => {
			if (event.defaultPrevented || event.button !== 0) return;
			const link = event.target instanceof Element ? event.target.closest("a[target=_blank]") : null;
			if (!link || !link.href || !mine(link.href)) return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			location.assign(link.href);
		},
		true,
	);
	const target = () => {
		const hash = location.hash;
		return hash.startsWith("#/") && hash[2] !== "/" && hash[2] !== "\\\\"
			? hash.slice(1)
			: null;
	};
	const open = () => {
		const path = target();
		if (signedIn && path) location.replace(path);
	};
	window.addEventListener("hashchange", open);
	window.addEventListener("message", async (event) => {
		if (event.source !== parent || event.origin !== origin) return;
		const message = event.data;
		if (!message || message.v !== 1 || message.type !== "hx:session") return;
		const session = message.session;
		const response = await fetch("/_hx/session", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				token: session.token,
				identity_token: session.identity_token,
				expires_at: session.expires_at,
			}),
		});
		const result = await response.json().catch(() => ({}));
		if (!response.ok) {
			document.body.textContent = result.detail || "Could not sign in.";
			return;
		}
		signedIn = true;
		if (target()) return open();
		if (result.created) location.reload();
		clearTimeout(timer);
		const wait = new Date(session.expires_at).getTime() - Date.now() - 180000;
		timer = setTimeout(() => post("hx:refresh"), Math.max(wait, 15000));
	});
	post("hx:ready");
})();
`;

export const bootstrapPage = `<!doctype html><meta charset="utf-8"><title>Superset</title><body style="font-family:system-ui;color:#555;padding:2rem">Signing in…<script src="/_hx/bridge.js"></script></body>`;
