import { Router, type Request, type Response } from "express";
import { getDatabaseStatus } from "../config/db.js";
import { env } from "../config/env.js";

const healthRouter = Router();

healthRouter.get("/", (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    status: "ok",
    service: "pixelmart-server",
    environment: env.nodeEnv,
    database: getDatabaseStatus(),
    timestamp: new Date().toISOString(),
  });
});

export default healthRouter;
