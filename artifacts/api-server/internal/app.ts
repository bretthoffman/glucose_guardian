import express, { type Express } from "express";
import cors from "cors";
import router from "./routes";

const app: Express = express();

app.disable("x-powered-by");

// The api serves JSON to native apps and the portal; it is never a browsing destination.
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

/**
 * CORS allowlist.
 *
 * This was `cors()` with no options, i.e. every origin allowed. Combined with the two doctor routes
 * that carry no auth middleware (`POST /api/doctor/sync`, `POST /api/doctor/order-decision`, whose
 * only credential is a 6-char code in the body), that made those endpoints reachable — and
 * brute-forceable — from any web page a doctor or guardian happened to have open.
 *
 * The MOBILE app is unaffected either way: React Native `fetch` is not a browser and sends no Origin,
 * and requests with no Origin are still allowed here. This only constrains browser callers, which
 * means the doctor portal. Set `DOCTOR_PORTAL_ORIGINS` (comma-separated) to its exact origin(s).
 *
 * If the variable is unset, ALL browser origins are rejected (fail closed). The portal going down
 * on a misconfigured deploy is the alarm we want; silently reopening cross-origin access is not.
 */
const allowedOrigins = (process.env.DOCTOR_PORTAL_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

if (allowedOrigins.length === 0) {
  console.error(
    "[cors] DOCTOR_PORTAL_ORIGINS is not set — REJECTING all browser origins. " +
      "The doctor portal cannot reach the api until it is set to the portal origin(s).",
  );
}

app.use(
  cors({
    origin(origin, callback) {
      // No Origin header = a native app, a server-to-server call, or curl — not a browser page.
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false); // reject without throwing (a throw would surface as a 500)
    },
    credentials: true,
  }),
);
// Only these three routes carry base64 photos; every other payload is small JSON
// (largest is the doctor sync snapshot: ≤300 readings + ≤200 log entries ≈ 90kb).
for (const photoRoute of ["/api/food/analyze-photo", "/api/medicine/label-photo", "/api/labs/read-photo"]) {
  app.use(photoRoute, express.json({ limit: "25mb" }));
}
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "256kb" }));

app.get("/", (_req, res) => {
  res.json({ ok: true, service: "glucose-guardian-api" });
});

app.use("/api", router);

export default app;
