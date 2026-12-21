// Cut odds off the main thread: a 1,500-player Day 1 takes ~1 s per 400 runs on a laptop and
// several on a phone. The page posts {id, data, opts}; we answer {id, odds, day2, line, ...}
// with Maps flattened to arrays (structured clone keeps Maps, but arrays are smaller).
import { buildModel, cutOdds } from "./engine.mjs";

self.onmessage = e => {
  const { id, data, opts } = e.data;
  try {
    const model = buildModel(data);
    const out = {};
    const base = cutOdds(model, opts);
    if (base) {
      out.odds = [...base.odds];
      out.day2 = base.day2 ? [...base.day2] : null;
      out.line = [...base.line];
      out.sims = base.sims; out.drawRate = base.drawRate; out.future = base.future; out.pending = base.pending;
    }
    // What-if for one player: their next result pinned to W, D and L.
    if (opts && opts.whatIf && base) {
      const { uid, g } = opts.whatIf;
      out.whatIf = {};
      for (const r of ["W", "D", "L"]) {
        const o = cutOdds(model, { ...opts, force: { [g]: { [uid]: r } } });
        out.whatIf[r] = { cut: o.odds.get(uid) ?? 0, day2: o.day2 ? o.day2.get(uid) ?? 0 : null };
      }
    }
    self.postMessage({ id, ok: true, ...out });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
