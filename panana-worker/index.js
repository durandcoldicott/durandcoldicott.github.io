/*
 * Panana's own Worker. It serves only Panana (durand.nz/panana, its API at
 * /api/reo/ and the old /reo address) with its own storage and reminder
 * schedule, separate from the website's Worker. Cloudflare routes send those
 * addresses here first (see wrangler.toml), so the website never sees them.
 *
 * The app's files live in ../panana and are published at the root of this
 * Worker's static assets, so /panana/app.js is looked up as /app.js.
 */
import { handlePanana, runReminders } from "../worker/panana.js";

const PREFIX = "/panana";

// Static files: strip the /panana prefix going in, and put it back on any
// redirect the assets layer makes (e.g. /login.html → /login).
function assetsUnderPrefix(assets) {
	return {
		async fetch(request) {
			const url = new URL(request.url);
			if (url.pathname.startsWith(PREFIX + "/")) url.pathname = url.pathname.slice(PREFIX.length);
			const res = await assets.fetch(new Request(url, request));
			const loc = res.headers.get("Location");
			if (loc && loc.startsWith("/") && !loc.startsWith(PREFIX + "/")) {
				const out = new Response(res.body, res);
				out.headers.set("Location", PREFIX + loc);
				return out;
			}
			return res;
		},
	};
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		// the app's pages use relative links, so it must live at /panana/
		if (url.pathname === PREFIX) {
			return new Response(null, { status: 301, headers: { Location: PREFIX + "/" + url.search } });
		}
		const res = await handlePanana(request, Object.assign({}, env, { ASSETS: assetsUnderPrefix(env.ASSETS) }), url);
		return res || new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "X-Robots-Tag": "noindex" } });
	},

	// every 15 minutes: practice reminders
	async scheduled(event, env, ctx) {
		ctx.waitUntil(runReminders(env));
	},
};
