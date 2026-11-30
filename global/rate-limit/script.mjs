export class RateLimit {
    #sites = new Map();

    async run (site, action, load, send) {
        let state = this.#sites.get(site);
        if (!state) {
            state = { limits: null, loading: null, expires: 0, calls: new Map(), until: 0, failures: 0 };
            this.#sites.set(site, state);
        }

        if (state.until > Date.now()) throw new Error(`MediaWiki rate limit reached. Try again in ${globalThis.Math.ceil((state.until - Date.now()) / 1_000)} seconds.`);
        if (!state.limits || state.expires <= Date.now()) {
            if (!state.loading) {
                state.loading = Promise.resolve().then(load).then((limits) => {
                    if (!limits || typeof limits !== "object") throw new Error("Could not read MediaWiki rate limits.");
                    state.limits = limits;
                    state.expires = Date.now() + 300_000;
                }).finally(() => { state.loading = null; });
            }
            await state.loading;
        }

        const now = Date.now(), actions = action === "rollback" ? [ "rollback", "edit" ] : [ action ];
        let wait = 0;
        for (const name of actions) {
            const limits = Object.values(state.limits[name] ?? { });
            const calls = state.calls.get(name) ?? [ ];
            for (const limit of limits) {
                if (!Number.isFinite(limit.hits) || limit.hits <= 0 || !Number.isFinite(limit.seconds) || limit.seconds <= 0) continue;
                const recent = calls.filter((time) => time > now - limit.seconds * 1_000);
                if (recent.length >= limit.hits) wait = globalThis.Math.max(wait, recent[recent.length - limit.hits] + limit.seconds * 1_000 - now);
            }
        }
        if (wait > 0) throw new Error(`MediaWiki rate limit would be exceeded. Try again in ${globalThis.Math.ceil(wait / 1_000)} seconds.`);

        for (const name of actions) {
            const limits = Object.values(state.limits[name] ?? { });
            const seconds = limits.reduce((max, limit) => globalThis.Math.max(max, Number(limit.seconds) || 0), 0);
            if (!seconds) continue;
            const calls = (state.calls.get(name) ?? [ ]).filter((time) => time > now - seconds * 1_000);
            calls.push(now);
            state.calls.set(name, calls);
        }

        try {
            const ret = await send();
            state.failures = 0;
            return ret;
        } catch (err) {
            const message = String(err?.message ?? err);
            if (!/ratelimit|rate.limit|HTTP 429/i.test(message)) throw err;
            state.failures++;
            const delay = globalThis.Math.max(Number(err?.retryAfter) || 0, globalThis.Math.min(60_000 * 2 ** (state.failures - 1), 900_000));
            state.until = Date.now() + delay;
            throw new Error(`MediaWiki rate limit reached. The action was not completed; try again in ${globalThis.Math.ceil(delay / 1_000)} seconds.`);
        }
    }
}
