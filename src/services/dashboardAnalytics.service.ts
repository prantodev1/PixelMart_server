import { Types } from "mongoose";
import { BUSINESS_TIMEZONE, DHAKA_MONTH_NAMES } from "../lib/dateTimezone.js";
import { OrderModel } from "../models/Order.model.js";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";
import { UserModel } from "../models/User.model.js";

/**
 * Computes Buyer overview metrics and recent purchases/downloads scoped strictly to buyerId.
 */
export async function getBuyerDashboardAnalytics(buyerId: string) {
  const buyerObjectId = new Types.ObjectId(buyerId);

  const [orderSummary, recentPurchases, recentDownloads, totalReviews] = await Promise.all([
    OrderModel.aggregate([
      { $match: { buyerId: buyerObjectId, paymentStatus: "paid" } },
      {
        $group: {
          _id: null,
          totalPurchases: { $sum: 1 },
          totalSpent: { $sum: "$totalAmount" },
          downloadableProductsCount: { $sum: { $size: "$items" } },
        },
      },
    ]),
    OrderModel.find({ buyerId: buyerObjectId }).sort({ createdAt: -1 }).limit(5).lean(),
    OrderModel.aggregate([
      { $match: { buyerId: buyerObjectId, paymentStatus: "paid" } },
      { $unwind: "$items" },
      {
        $sort: {
          "items.lastDownloadedAt": -1,
          createdAt: -1,
        },
      },
      { $limit: 5 },
      {
        $project: {
          _id: 0,
          orderId: "$_id",
          orderNumber: "$orderNumber",
          productId: "$items.productId",
          title: "$items.title",
          thumbnailUrl: "$items.thumbnailUrl",
          fileType: "$items.fileType",
          fileSizeLabel: "$items.fileSizeLabel",
          downloadCount: "$items.downloadCount",
          lastDownloadedAt: "$items.lastDownloadedAt",
          purchasedAt: "$createdAt",
        },
      },
    ]),
    ReviewModel.countDocuments({ buyerId: buyerObjectId }),
  ]);

  const stats = orderSummary[0] ?? {
    totalPurchases: 0,
    totalSpent: 0,
    downloadableProductsCount: 0,
  };

  return {
    stats: {
      totalPurchases: stats.totalPurchases,
      totalSpent: Number((stats.totalSpent ?? 0).toFixed(2)),
      downloadableProductsCount: stats.downloadableProductsCount,
      totalReviews,
    },
    recentPurchases,
    recentDownloads,
  };
}

/**
 * Computes Seller overview metrics, monthly trends (Asia/Dhaka), and best-selling products scoped strictly to sellerId.
 */
export async function getSellerDashboardAnalytics(sellerId: string) {
  const sellerObjectId = new Types.ObjectId(sellerId);

  const [productStatusAgg, ratingAgg, salesSummaryAgg, monthlySalesAgg, bestSellingProducts] =
    await Promise.all([
      ProductModel.aggregate([
        { $match: { sellerId: sellerObjectId } },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
      ]),
      ProductModel.aggregate([
        { $match: { sellerId: sellerObjectId, reviewCount: { $gt: 0 } } },
        {
          $group: {
            _id: null,
            avgRating: { $avg: "$averageRating" },
          },
        },
      ]),
      OrderModel.aggregate([
        { $match: { paymentStatus: "paid", "items.sellerId": sellerObjectId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerObjectId } },
        {
          $group: {
            _id: null,
            totalSales: { $sum: "$items.quantity" },
            grossSales: { $sum: "$items.unitPrice" },
            platformCommission: { $sum: "$items.commissionAmount" },
            estimatedEarnings: { $sum: "$items.sellerNetAmount" },
          },
        },
      ]),
      OrderModel.aggregate([
        { $match: { paymentStatus: "paid", "items.sellerId": sellerObjectId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerObjectId } },
        {
          $group: {
            _id: {
              year: { $year: { date: "$createdAt", timezone: BUSINESS_TIMEZONE } },
              month: { $month: { date: "$createdAt", timezone: BUSINESS_TIMEZONE } },
            },
            sales: { $sum: "$items.quantity" },
            gross: { $sum: "$items.unitPrice" },
            earnings: { $sum: "$items.sellerNetAmount" },
          },
        },
        { $sort: { "_id.year": -1, "_id.month": -1 } },
        { $limit: 12 },
        { $sort: { "_id.year": 1, "_id.month": 1 } },
      ]),
      ProductModel.find({ sellerId: sellerObjectId, status: "approved" })
        .select("title categoryName effectivePrice totalSales averageRating thumbnailUrl")
        .sort({ totalSales: -1, averageRating: -1 })
        .limit(5)
        .lean(),
    ]);

  const statusCounts = {
    totalProducts: 0,
    approvedProducts: 0,
    pendingProducts: 0,
    rejectedProducts: 0,
    archivedProducts: 0,
  };

  for (const row of productStatusAgg) {
    statusCounts.totalProducts += row.count;
    if (row._id === "approved") statusCounts.approvedProducts = row.count;
    if (row._id === "pending") statusCounts.pendingProducts = row.count;
    if (row._id === "rejected") statusCounts.rejectedProducts = row.count;
    if (row._id === "archived") statusCounts.archivedProducts = row.count;
  }

  const sales = salesSummaryAgg[0] ?? {
    totalSales: 0,
    grossSales: 0,
    platformCommission: 0,
    estimatedEarnings: 0,
  };

  const monthlyStats = monthlySalesAgg.map((entry) => ({
    month: `${DHAKA_MONTH_NAMES[(entry._id.month - 1) % 12]} ${entry._id.year}`,
    sales: entry.sales,
    gross: Number(entry.gross.toFixed(2)),
    earnings: Number(entry.earnings.toFixed(2)),
  }));

  return {
    stats: {
      ...statusCounts,
      totalSales: sales.totalSales,
      grossSales: Number((sales.grossSales ?? 0).toFixed(2)),
      platformCommission: Number((sales.platformCommission ?? 0).toFixed(2)),
      estimatedEarnings: Number((sales.estimatedEarnings ?? 0).toFixed(2)),
      averageRating: ratingAgg[0] ? Number(ratingAgg[0].avgRating.toFixed(2)) : 0,
    },
    monthlyStats,
    bestSellingProducts,
  };
}

/**
 * Computes marketplace-wide Admin overview metrics and monthly/category series (Asia/Dhaka).
 */
export async function getAdminDashboardAnalytics() {
  const [
    userRoleAgg,
    productStatusAgg,
    pendingSellerApps,
    orderStatsAgg,
    monthlyRevenueAgg,
    userRegistrationAgg,
    categoryDistributionAgg,
  ] = await Promise.all([
    UserModel.aggregate([
      {
        $group: {
          _id: "$role",
          count: { $sum: 1 },
        },
      },
    ]),
    ProductModel.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]),
    UserModel.countDocuments({ "sellerApplication.status": "pending" }),
    OrderModel.aggregate([
      {
        $group: {
          _id: "$paymentStatus",
          orders: { $sum: 1 },
          revenue: { $sum: "$totalAmount" },
        },
      },
    ]),
    OrderModel.aggregate([
      { $match: { paymentStatus: "paid" } },
      {
        $group: {
          _id: {
            year: { $year: { date: "$createdAt", timezone: BUSINESS_TIMEZONE } },
            month: { $month: { date: "$createdAt", timezone: BUSINESS_TIMEZONE } },
          },
          orders: { $sum: 1 },
          revenue: { $sum: "$totalAmount" },
        },
      },
      { $sort: { "_id.year": -1, "_id.month": -1 } },
      { $limit: 12 },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]),
    UserModel.aggregate([
      {
        $group: {
          _id: {
            year: { $year: { date: "$createdAt", timezone: BUSINESS_TIMEZONE } },
            month: { $month: { date: "$createdAt", timezone: BUSINESS_TIMEZONE } },
          },
          users: { $sum: 1 },
        },
      },
      { $sort: { "_id.year": -1, "_id.month": -1 } },
      { $limit: 12 },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]),
    ProductModel.aggregate([
      {
        $group: {
          _id: "$categoryName",
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
    ]),
  ]);

  let totalUsers = 0;
  let totalSellers = 0;
  let totalBuyers = 0;
  let totalAdmins = 0;
  for (const row of userRoleAgg) {
    totalUsers += row.count;
    if (row._id === "seller") totalSellers = row.count;
    if (row._id === "buyer") totalBuyers = row.count;
    if (row._id === "admin") totalAdmins = row.count;
  }

  let totalProducts = 0;
  let pendingApprovals = 0;
  let approvedProducts = 0;
  for (const row of productStatusAgg) {
    totalProducts += row.count;
    if (row._id === "pending") pendingApprovals = row.count;
    if (row._id === "approved") approvedProducts = row.count;
  }

  let totalOrders = 0;
  let paidOrders = 0;
  let verifiedGrossRevenue = 0;
  for (const row of orderStatsAgg) {
    totalOrders += row.orders;
    if (row._id === "paid") {
      paidOrders = row.orders;
      verifiedGrossRevenue = row.revenue;
    }
  }

  const monthlyRevenueStats = monthlyRevenueAgg.map((entry) => ({
    month: `${DHAKA_MONTH_NAMES[(entry._id.month - 1) % 12]} ${entry._id.year}`,
    orders: entry.orders,
    revenue: Number(entry.revenue.toFixed(2)),
  }));

  const userRegistrationStats = userRegistrationAgg.map((entry) => ({
    month: `${DHAKA_MONTH_NAMES[(entry._id.month - 1) % 12]} ${entry._id.year}`,
    users: entry.users,
  }));

  const categoryDistribution = categoryDistributionAgg.map((entry) => ({
    category: entry._id || "Uncategorized",
    count: entry.count,
  }));

  return {
    stats: {
      totalUsers,
      totalSellers,
      totalBuyers,
      totalAdmins,
      totalProducts,
      approvedProducts,
      pendingApprovals,
      pendingSellerApps,
      totalOrders,
      paidOrders,
      verifiedGrossRevenue: Number(verifiedGrossRevenue.toFixed(2)),
    },
    monthlyRevenueStats,
    userRegistrationStats,
    categoryDistribution,
  };
}
