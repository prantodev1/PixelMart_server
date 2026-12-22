import { Router, type NextFunction, type Request, type Response } from "express";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../middlewares/auth.middleware.js";
import {
  getAdminDashboardAnalytics,
  getBuyerDashboardAnalytics,
  getSellerDashboardAnalytics,
} from "../services/dashboardAnalytics.service.js";

const dashboardRouter = Router();

// Buyer Overview Aggregation (Challenge 3)
dashboardRouter.get(
  "/buyer",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getBuyerDashboardAnalytics(req.user!.id);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

// Seller Overview Aggregation (Challenge 3)
dashboardRouter.get(
  "/seller",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getSellerDashboardAnalytics(req.user!.id);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

// Admin Overview Aggregation (Challenge 3)
dashboardRouter.get(
  "/admin",
  verifyToken,
  verifyAdmin,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getAdminDashboardAnalytics();
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
);

export default dashboardRouter;
