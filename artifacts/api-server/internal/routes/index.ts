import { Router, type IRouter } from "express";
import { quotaGate } from "../caller-identity";
import healthRouter from "./health";
import glucoseRouter from "./glucose";
import insulinRouter from "./insulin";
import foodRouter from "./food";
import medicineRouter from "./medicine";
import cgmRouter from "./cgm";
import chatRouter from "./chat";
import predictRouter from "./predict";
import doctorRouter from "./doctor";
import doctorTrialRouter from "./doctor-trial";
import labsRouter from "./labs";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/glucose", glucoseRouter);
router.use("/insulin", insulinRouter);
// Durable quotas in front of every endpoint that spends LLM money or proxies CGM
// sign-ins (internal/caller-identity.ts). Path-specific gates go before their routers.
router.use("/food/analyze-photo", quotaGate("llmPhoto"));
router.use("/food/lookup", quotaGate("llmLookup"));
router.use("/food/estimate", quotaGate("llmLookup"));
router.use("/medicine/label-photo", quotaGate("llmPhoto"));
router.use("/labs/read-photo", quotaGate("llmPhoto"));
router.use("/cgm/dexcom/connect", quotaGate("cgmConnect"));
router.use("/cgm/libre/connect", quotaGate("cgmConnect"));
router.use("/food", foodRouter);
router.use("/medicine", medicineRouter);
router.use("/cgm", cgmRouter);
router.use("/chat", quotaGate("llmChat"), chatRouter);
router.use("/predict", quotaGate("predict"), predictRouter);
router.use("/labs", labsRouter);
// Mounted before /doctor so the pass routes never pass through the doctor-session guards.
router.use("/doctor/trial", doctorTrialRouter);
router.use("/doctor", doctorRouter);

export default router;
