import { Types } from "mongoose";
import { callStructuredAiProvider } from "../lib/aiProvider.js";
import {
  formatCurrencyAmount,
  getAsiaDhakaDateRanges,
} from "../lib/dateTimezone.js";
import { AppError } from "../middlewares/errorHandler.js";
import { CategoryModel } from "../models/Category.model.js";
import { OrderModel } from "../models/Order.model.js";
import { PaymentModel } from "../models/Payment.model.js";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";
import { UserModel, type UserRole } from "../models/User.model.js";
import {
  getAdminDashboardAnalytics,
  getBuyerDashboardAnalytics,
  getSellerDashboardAnalytics,
} from "./dashboardAnalytics.service.js";

export interface AiChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AiHighlight {
  label: string;
  value: string;
  note?: string;
}

export interface AiAssistantResult {
  role: UserRole;
  timezone: string;
  dateLabel: string;
  answer: string;
  highlights: AiHighlight[];
  recommendations: Array<{
    reason: string;
    product: Record<string, unknown>;
  }>;
  limitations: string[];
}

export interface CurrencySalesBucket {
  currency: string;
  uniqueOrders: number;
  unitsSold: number;
  grossSales: number;
  platformCommission: number;
  netEarnings: number;
}

interface RawCurrencyAggRow {
  _id: string | null;
  orderIds?: unknown[];
  ordersCount?: number;
  unitsSold?: number;
  grossSales?: number;
  platformCommission?: number;
  netEarnings?: number;
}

interface AiModelStructuredReply {
  answer?: string;
  recommendedProducts?: Array<{ productId?: string; reason?: string }>;
  highlightKeys?: string[];
  limitationKeys?: string[];
}

function normalizeCurrencyBuckets(rows: RawCurrencyAggRow[]): CurrencySalesBucket[] {
  return rows.map((row) => ({
    currency: (row._id || "usd").toLowerCase(),
    uniqueOrders: Array.isArray(row.orderIds)
      ? row.orderIds.length
      : Number(row.ordersCount ?? 0),
    unitsSold: Number(row.unitsSold ?? 0),
    grossSales: Number((row.grossSales ?? 0).toFixed(2)),
    platformCommission: Number((row.platformCommission ?? 0).toFixed(2)),
    netEarnings: Number((row.netEarnings ?? 0).toFixed(2)),
  }));
}

function sumBucketCounts(buckets: CurrencySalesBucket[]): {
  uniqueOrders: number;
  unitsSold: number;
} {
  return buckets.reduce(
    (acc, bucket) => ({
      uniqueOrders: acc.uniqueOrders + bucket.uniqueOrders,
      unitsSold: acc.unitsSold + bucket.unitsSold,
    }),
    { uniqueOrders: 0, unitsSold: 0 }
  );
}

function formatBucketMoney(
  buckets: CurrencySalesBucket[],
  field: "grossSales" | "platformCommission" | "netEarnings"
): string {
  if (buckets.length === 0) {
    return formatCurrencyAmount(0, "usd");
  }
  if (buckets.length === 1) {
    return formatCurrencyAmount(buckets[0][field], buckets[0].currency);
  }
  return buckets
    .map(
      (bucket) =>
        `${formatCurrencyAmount(bucket[field], bucket.currency)} (${bucket.currency.toUpperCase()})`
    )
    .join(" + ");
}

function selectHighlights(
  catalog: Record<string, AiHighlight>,
  requestedKeys: string[] | undefined,
  fallbackKeys: string[]
): AiHighlight[] {
  const keys = Array.isArray(requestedKeys) && requestedKeys.length > 0
    ? requestedKeys.filter((k) => k in catalog)
    : [];
  const chosen = keys.length > 0 ? keys : fallbackKeys.filter((k) => k in catalog);
  return chosen.slice(0, 4).map((k) => catalog[k]);
}

function formatConversationHistory(history: AiChatTurn[]): string {
  if (history.length === 0) {
    return "None";
  }
  return history
    .slice(-6)
    .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.content}`)
    .join("\n");
}

/**
 * Deterministic Buyer context: approved catalog + buyer-owned order/review summary.
 */
export async function buildBuyerAiData(
  buyerId: string,
  referenceDate: Date = new Date()
) {
  if (!Types.ObjectId.isValid(buyerId)) {
    throw new AppError("Invalid authenticated user ID.", 401);
  }

  const buyerObjectId = new Types.ObjectId(buyerId);
  const ranges = getAsiaDhakaDateRanges(referenceDate);

  const [
    approvedProducts,
    categories,
    categoryAgg,
    dashboardData,
    buyerOrders,
    buyerReviews,
  ] = await Promise.all([
    ProductModel.find({ status: "approved" })
      .select(
        "_id title slug categoryName shortDescription effectivePrice regularPrice discountPrice tags fileType fileSizeLabel averageRating reviewCount totalSales thumbnailUrl sellerName"
      )
      .sort({ totalSales: -1, averageRating: -1, createdAt: -1 })
      .limit(60)
      .lean(),
    CategoryModel.find({ isActive: true }).select("name slug").lean(),
    ProductModel.aggregate([
      { $match: { status: "approved" } },
      {
        $group: {
          _id: "$categoryName",
          count: { $sum: 1 },
          minPrice: { $min: "$effectivePrice" },
          maxPrice: { $max: "$effectivePrice" },
        },
      },
      { $sort: { count: -1 } },
    ]),
    getBuyerDashboardAnalytics(buyerId),
    OrderModel.aggregate([
      { $match: { buyerId: buyerObjectId } },
      { $sort: { createdAt: -1 } },
      { $limit: 20 },
      {
        $lookup: {
          from: "payments",
          localField: "paymentId",
          foreignField: "_id",
          as: "paymentDoc",
        },
      },
      {
        $unwind: {
          path: "$paymentDoc",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          _id: 1,
          orderNumber: 1,
          subtotal: 1,
          discountAmount: 1,
          totalAmount: 1,
          paymentStatus: 1,
          orderStatus: 1,
          currency: { $ifNull: [{ $toLower: "$paymentDoc.currency" }, "usd"] },
          createdAt: 1,
          items: {
            $map: {
              input: "$items",
              as: "item",
              in: {
                productId: "$$item.productId",
                title: "$$item.title",
                unitPrice: "$$item.unitPrice",
                fileType: "$$item.fileType",
                sellerName: "$$item.sellerName",
                downloadCount: "$$item.downloadCount",
              },
            },
          },
        },
      },
    ]),
    ReviewModel.find({ buyerId: buyerObjectId })
      .select("productId productTitle rating comment isRemoved createdAt")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
  ]);

  const categoryCounts = categories.map((cat) => {
    const match = categoryAgg.find((row) => row._id === cat.name);
    return {
      category: cat.name,
      slug: cat.slug,
      approvedCount: match?.count ?? 0,
      minPrice: match?.minPrice ?? null,
      maxPrice: match?.maxPrice ?? null,
    };
  });

  const paidOrdersByCurrencyMap = new Map<string, number>();
  for (const order of buyerOrders) {
    if (order.paymentStatus === "paid") {
      const cur = (order.currency || "usd").toLowerCase();
      paidOrdersByCurrencyMap.set(
        cur,
        (paidOrdersByCurrencyMap.get(cur) ?? 0) + Number(order.totalAmount ?? 0)
      );
    }
  }
  const spentDisplay =
    paidOrdersByCurrencyMap.size === 0
      ? formatCurrencyAmount(0, "usd")
      : Array.from(paidOrdersByCurrencyMap.entries())
          .map(([cur, amt]) => formatCurrencyAmount(amt, cur))
          .join(" + ");

  const highlightCatalog: Record<string, AiHighlight> = {
    total_purchases: {
      label: "Paid Orders",
      value: String(dashboardData.stats.totalPurchases),
    },
    downloadable_products: {
      label: "Purchased Products",
      value: String(dashboardData.stats.downloadableProductsCount),
    },
    total_spent: {
      label: "Total Spent",
      value: spentDisplay,
    },
    approved_catalog_count: {
      label: "Approved Marketplace Products",
      value: String(approvedProducts.length),
    },
    total_reviews: {
      label: "My Reviews",
      value: String(dashboardData.stats.totalReviews),
    },
  };

  return {
    ranges,
    approvedProducts,
    categoryCounts,
    buyerStats: dashboardData.stats,
    spentDisplay,
    buyerOrders,
    buyerReviews,
    highlightCatalog,
  };
}

/**
 * Deterministic Seller context: strictly scoped to sellerId with Asia/Dhaka date windows and 10%/90% split.
 */
export async function buildSellerAiData(
  sellerId: string,
  referenceDate: Date = new Date()
) {
  if (!Types.ObjectId.isValid(sellerId)) {
    throw new AppError("Invalid authenticated seller ID.", 401);
  }

  const sellerObjectId = new Types.ObjectId(sellerId);
  const ranges = getAsiaDhakaDateRanges(referenceDate);

  const buildWindowPipeline = (dateFilter?: { $gte: Date; $lte: Date }) => [
    {
      $match: {
        paymentStatus: "paid",
        "items.sellerId": sellerObjectId,
        ...(dateFilter ? { createdAt: dateFilter } : {}),
      },
    },
    {
      $lookup: {
        from: "payments",
        localField: "paymentId",
        foreignField: "_id",
        as: "paymentDoc",
      },
    },
    {
      $unwind: {
        path: "$paymentDoc",
        preserveNullAndEmptyArrays: true,
      },
    },
    { $unwind: "$items" },
    { $match: { "items.sellerId": sellerObjectId } },
    {
      $group: {
        _id: { $ifNull: [{ $toLower: "$paymentDoc.currency" }, "usd"] },
        orderIds: { $addToSet: "$_id" },
        unitsSold: { $sum: "$items.quantity" },
        grossSales: { $sum: "$items.unitPrice" },
        platformCommission: { $sum: "$items.commissionAmount" },
        netEarnings: { $sum: "$items.sellerNetAmount" },
      },
    },
  ];

  const [
    dashboardData,
    sellerProducts,
    todayAgg,
    thisMonthAgg,
    lastMonthAgg,
    allTimeAgg,
    thisMonthTopProductAgg,
    allTimeTopRevenueAgg,
  ] = await Promise.all([
    getSellerDashboardAnalytics(sellerId),
    ProductModel.find({ sellerId: sellerObjectId })
      .select(
        "_id title categoryName effectivePrice regularPrice discountPrice status rejectionReason totalSales averageRating reviewCount createdAt"
      )
      .sort({ totalSales: -1, createdAt: -1 })
      .lean(),
    OrderModel.aggregate(
      buildWindowPipeline({ $gte: ranges.todayStart, $lte: ranges.todayEnd })
    ),
    OrderModel.aggregate(
      buildWindowPipeline({ $gte: ranges.thisMonthStart, $lte: ranges.thisMonthEnd })
    ),
    OrderModel.aggregate(
      buildWindowPipeline({ $gte: ranges.lastMonthStart, $lte: ranges.lastMonthEnd })
    ),
    OrderModel.aggregate(buildWindowPipeline()),
    OrderModel.aggregate([
      {
        $match: {
          paymentStatus: "paid",
          "items.sellerId": sellerObjectId,
          createdAt: { $gte: ranges.thisMonthStart, $lte: ranges.thisMonthEnd },
        },
      },
      { $unwind: "$items" },
      { $match: { "items.sellerId": sellerObjectId } },
      {
        $group: {
          _id: "$items.productId",
          title: { $first: "$items.title" },
          unitsSold: { $sum: "$items.quantity" },
          grossSales: { $sum: "$items.unitPrice" },
          netEarnings: { $sum: "$items.sellerNetAmount" },
        },
      },
      { $sort: { unitsSold: -1, grossSales: -1 } },
      { $limit: 5 },
    ]),
    OrderModel.aggregate([
      {
        $match: {
          paymentStatus: "paid",
          "items.sellerId": sellerObjectId,
        },
      },
      { $unwind: "$items" },
      { $match: { "items.sellerId": sellerObjectId } },
      {
        $group: {
          _id: "$items.productId",
          title: { $first: "$items.title" },
          unitsSold: { $sum: "$items.quantity" },
          grossSales: { $sum: "$items.unitPrice" },
          netEarnings: { $sum: "$items.sellerNetAmount" },
        },
      },
      { $sort: { grossSales: -1, unitsSold: -1 } },
      { $limit: 5 },
    ]),
  ]);

  const todayBuckets = normalizeCurrencyBuckets(todayAgg as RawCurrencyAggRow[]);
  const thisMonthBuckets = normalizeCurrencyBuckets(thisMonthAgg as RawCurrencyAggRow[]);
  const lastMonthBuckets = normalizeCurrencyBuckets(lastMonthAgg as RawCurrencyAggRow[]);
  const allTimeBuckets = normalizeCurrencyBuckets(allTimeAgg as RawCurrencyAggRow[]);

  const todayCounts = sumBucketCounts(todayBuckets);
  const thisMonthCounts = sumBucketCounts(thisMonthBuckets);
  const lastMonthCounts = sumBucketCounts(lastMonthBuckets);
  const allTimeCounts = sumBucketCounts(allTimeBuckets);

  const highestSalesProduct =
    [...sellerProducts].sort((a, b) => b.totalSales - a.totalSales)[0] ?? null;
  const bestRatedProduct =
    sellerProducts
      .filter((p) => p.reviewCount > 0)
      .sort((a, b) => b.averageRating - a.averageRating || b.reviewCount - a.reviewCount)[0] ??
    null;

  const productsByStatus = {
    approved: sellerProducts.filter((p) => p.status === "approved").map((p) => p.title),
    pending: sellerProducts.filter((p) => p.status === "pending").map((p) => p.title),
    rejected: sellerProducts
      .filter((p) => p.status === "rejected")
      .map((p) => ({ title: p.title, reason: p.rejectionReason })),
    archived: sellerProducts.filter((p) => p.status === "archived").map((p) => p.title),
  };

  // Month-over-month comparison per matching currency
  const monthComparisonByCurrency = Array.from(
    new Set([
      ...thisMonthBuckets.map((b) => b.currency),
      ...lastMonthBuckets.map((b) => b.currency),
    ])
  ).map((currency) => {
    const cur = thisMonthBuckets.find((b) => b.currency === currency);
    const prev = lastMonthBuckets.find((b) => b.currency === currency);
    const curGross = cur?.grossSales ?? 0;
    const prevGross = prev?.grossSales ?? 0;
    const curNet = cur?.netEarnings ?? 0;
    const prevNet = prev?.netEarnings ?? 0;
    return {
      currency,
      thisMonthGross: curGross,
      lastMonthGross: prevGross,
      grossDelta: Number((curGross - prevGross).toFixed(2)),
      thisMonthNet: curNet,
      lastMonthNet: prevNet,
      netDelta: Number((curNet - prevNet).toFixed(2)),
      grossPctChange:
        prevGross > 0
          ? Number((((curGross - prevGross) / prevGross) * 100).toFixed(1))
          : null,
    };
  });

  const highlightCatalog: Record<string, AiHighlight> = {
    today_net_earnings: {
      label: "Today Net Earnings (90%)",
      value: formatBucketMoney(todayBuckets, "netEarnings"),
      note: `${ranges.todayLabel} (${ranges.timezone})`,
    },
    today_gross_sales: {
      label: "Today Gross Sales",
      value: formatBucketMoney(todayBuckets, "grossSales"),
    },
    today_commission: {
      label: "Today Platform Commission (10%)",
      value: formatBucketMoney(todayBuckets, "platformCommission"),
    },
    today_sales_units: {
      label: "Today Units / Orders",
      value: `${todayCounts.unitsSold} units (${todayCounts.uniqueOrders} orders)`,
    },
    month_net_earnings: {
      label: `${ranges.thisMonthLabel} Net Earnings (90%)`,
      value: formatBucketMoney(thisMonthBuckets, "netEarnings"),
    },
    month_gross_sales: {
      label: `${ranges.thisMonthLabel} Gross Sales`,
      value: formatBucketMoney(thisMonthBuckets, "grossSales"),
    },
    all_time_net_earnings: {
      label: "All-Time Net Earnings (90%)",
      value: formatBucketMoney(allTimeBuckets, "netEarnings"),
    },
    all_time_orders: {
      label: "All-Time Paid Orders / Units",
      value: `${allTimeCounts.uniqueOrders} orders / ${allTimeCounts.unitsSold} units`,
    },
    pending_products: {
      label: "Pending Products",
      value: String(dashboardData.stats.pendingProducts),
    },
    approved_products: {
      label: "Approved Products",
      value: String(dashboardData.stats.approvedProducts),
    },
    average_rating: {
      label: "Average Product Rating",
      value:
        dashboardData.stats.averageRating > 0
          ? `${dashboardData.stats.averageRating} / 5`
          : "No reviews yet",
    },
  };

  return {
    ranges,
    dashboardStats: dashboardData.stats,
    monthlyStats: dashboardData.monthlyStats,
    today: { counts: todayCounts, byCurrency: todayBuckets },
    thisMonth: { counts: thisMonthCounts, byCurrency: thisMonthBuckets },
    lastMonth: { counts: lastMonthCounts, byCurrency: lastMonthBuckets },
    allTime: { counts: allTimeCounts, byCurrency: allTimeBuckets },
    monthComparison: {
      unitsDelta: thisMonthCounts.unitsSold - lastMonthCounts.unitsSold,
      ordersDelta: thisMonthCounts.uniqueOrders - lastMonthCounts.uniqueOrders,
      byCurrency: monthComparisonByCurrency,
    },
    topProductsThisMonth: thisMonthTopProductAgg,
    topRevenueProductsAllTime: allTimeTopRevenueAgg,
    highestSalesProduct,
    bestRatedProduct,
    productsByStatus,
    sellerProductsCount: sellerProducts.length,
    highlightCatalog,
  };
}

/**
 * Deterministic Admin context: marketplace-wide counts, Asia/Dhaka date boundaries, and honest audit limitations.
 */
export async function buildAdminAiData(referenceDate: Date = new Date()) {
  const ranges = getAsiaDhakaDateRanges(referenceDate);

  const buildOrderCurrencyPipeline = (dateFilter?: { $gte: Date; $lte: Date }) => [
    {
      $match: {
        paymentStatus: "paid",
        ...(dateFilter ? { createdAt: dateFilter } : {}),
      },
    },
    {
      $lookup: {
        from: "payments",
        localField: "paymentId",
        foreignField: "_id",
        as: "paymentDoc",
      },
    },
    {
      $unwind: {
        path: "$paymentDoc",
        preserveNullAndEmptyArrays: true,
      },
    },
    { $unwind: "$items" },
    {
      $group: {
        _id: { $ifNull: [{ $toLower: "$paymentDoc.currency" }, "usd"] },
        orderIds: { $addToSet: "$_id" },
        unitsSold: { $sum: "$items.quantity" },
        grossSales: { $sum: "$items.unitPrice" },
        platformCommission: { $sum: "$items.commissionAmount" },
        netEarnings: { $sum: "$items.sellerNetAmount" },
      },
    },
  ];

  const [
    dashboardData,
    blockedUsersCount,
    productStatusAgg,
    todayOrdersAgg,
    thisMonthOrdersAgg,
    lastMonthOrdersAgg,
    allTimeOrdersAgg,
    sellerAppStatusAgg,
    sellerAppsApprovedToday,
    sellerAppsRejectedToday,
    paymentStatusAgg,
    reviewStatsAgg,
    reviewsSubmittedToday,
  ] = await Promise.all([
    getAdminDashboardAnalytics(),
    UserModel.countDocuments({ accountStatus: "blocked" }),
    ProductModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    OrderModel.aggregate(
      buildOrderCurrencyPipeline({ $gte: ranges.todayStart, $lte: ranges.todayEnd })
    ),
    OrderModel.aggregate(
      buildOrderCurrencyPipeline({ $gte: ranges.thisMonthStart, $lte: ranges.thisMonthEnd })
    ),
    OrderModel.aggregate(
      buildOrderCurrencyPipeline({ $gte: ranges.lastMonthStart, $lte: ranges.lastMonthEnd })
    ),
    OrderModel.aggregate(buildOrderCurrencyPipeline()),
    UserModel.aggregate([
      {
        $match: {
          "sellerApplication.status": { $in: ["pending", "approved", "rejected"] },
        },
      },
      { $group: { _id: "$sellerApplication.status", count: { $sum: 1 } } },
    ]),
    UserModel.countDocuments({
      "sellerApplication.status": "approved",
      "sellerApplication.reviewedAt": { $gte: ranges.todayStart, $lte: ranges.todayEnd },
    }),
    UserModel.countDocuments({
      "sellerApplication.status": "rejected",
      "sellerApplication.reviewedAt": { $gte: ranges.todayStart, $lte: ranges.todayEnd },
    }),
    PaymentModel.aggregate([
      {
        $group: {
          _id: {
            status: "$status",
            currency: { $ifNull: [{ $toLower: "$currency" }, "usd"] },
          },
          count: { $sum: 1 },
          totalAmount: { $sum: "$amount" },
        },
      },
    ]),
    ReviewModel.aggregate([
      { $group: { _id: "$isRemoved", count: { $sum: 1 } } },
    ]),
    ReviewModel.countDocuments({
      createdAt: { $gte: ranges.todayStart, $lte: ranges.todayEnd },
    }),
  ]);

  const productCounts = {
    total: 0,
    approved: 0,
    pending: 0,
    rejected: 0,
    archived: 0,
  };
  for (const row of productStatusAgg) {
    productCounts.total += row.count;
    if (row._id === "approved") productCounts.approved = row.count;
    if (row._id === "pending") productCounts.pending = row.count;
    if (row._id === "rejected") productCounts.rejected = row.count;
    if (row._id === "archived") productCounts.archived = row.count;
  }

  const sellerApplications = {
    pending: 0,
    approvedTotal: 0,
    rejectedTotal: 0,
    approvedToday: sellerAppsApprovedToday,
    rejectedToday: sellerAppsRejectedToday,
  };
  for (const row of sellerAppStatusAgg) {
    if (row._id === "pending") sellerApplications.pending = row.count;
    if (row._id === "approved") sellerApplications.approvedTotal = row.count;
    if (row._id === "rejected") sellerApplications.rejectedTotal = row.count;
  }

  const paymentCountsByStatus: Record<string, number> = {
    paid: 0,
    pending: 0,
    failed: 0,
    cancelled: 0,
  };
  const paymentAmountsByStatusAndCurrency: Array<{
    status: string;
    currency: string;
    count: number;
    totalAmount: number;
  }> = [];
  for (const row of paymentStatusAgg) {
    const status = String(row._id?.status ?? "unknown");
    const currency = String(row._id?.currency ?? "usd");
    paymentCountsByStatus[status] = (paymentCountsByStatus[status] ?? 0) + row.count;
    paymentAmountsByStatusAndCurrency.push({
      status,
      currency,
      count: row.count,
      totalAmount: Number((row.totalAmount ?? 0).toFixed(2)),
    });
  }

  let activeReviews = 0;
  let removedReviews = 0;
  for (const row of reviewStatsAgg) {
    if (row._id === true) removedReviews = row.count;
    else activeReviews = row.count;
  }

  const todayBuckets = normalizeCurrencyBuckets(todayOrdersAgg as RawCurrencyAggRow[]);
  const thisMonthBuckets = normalizeCurrencyBuckets(
    thisMonthOrdersAgg as RawCurrencyAggRow[]
  );
  const lastMonthBuckets = normalizeCurrencyBuckets(
    lastMonthOrdersAgg as RawCurrencyAggRow[]
  );
  const allTimeBuckets = normalizeCurrencyBuckets(allTimeOrdersAgg as RawCurrencyAggRow[]);

  const todayCounts = sumBucketCounts(todayBuckets);
  const allTimeCounts = sumBucketCounts(allTimeBuckets);

  const limitationCatalog = {
    product_moderation_today:
      "Product moderation audit history for today (products approved or rejected today) is unavailable because Product documents do not store dedicated approvedAt or rejectedAt timestamps (updatedAt also changes on sales and rating updates).",
    refunded_payments:
      "Refunded payments are not tracked in the database; Payment records only support paid, pending, failed, and cancelled statuses.",
    reviews_awaiting_moderation:
      "Reviews do not have an awaiting-moderation queue status; verified buyer reviews are published immediately and moderated post-publish via isRemoved.",
  };

  const highlightCatalog: Record<string, AiHighlight> = {
    today_gross_revenue: {
      label: "Today Marketplace Gross Revenue",
      value: formatBucketMoney(todayBuckets, "grossSales"),
      note: `${ranges.todayLabel} (${ranges.timezone})`,
    },
    today_platform_commission: {
      label: "Today Platform Commission (10%)",
      value: formatBucketMoney(todayBuckets, "platformCommission"),
    },
    today_paid_orders: {
      label: "Today Paid Orders / Units",
      value: `${todayCounts.uniqueOrders} orders / ${todayCounts.unitsSold} units`,
    },
    pending_products: {
      label: "Products Pending Approval",
      value: String(productCounts.pending),
    },
    approved_products: {
      label: "Published Approved Products",
      value: String(productCounts.approved),
    },
    pending_seller_apps: {
      label: "Pending Seller Applications",
      value: String(sellerApplications.pending),
    },
    blocked_users: {
      label: "Blocked Users",
      value: String(blockedUsersCount),
    },
    total_users: {
      label: "Total Users",
      value: `${dashboardData.stats.totalUsers} (${dashboardData.stats.totalBuyers} buyers, ${dashboardData.stats.totalSellers} sellers)`,
    },
    paid_payments: {
      label: "Paid / Total Payments",
      value: `${paymentCountsByStatus.paid} paid (${Object.values(paymentCountsByStatus).reduce((a, b) => a + b, 0)} total)`,
    },
    reviews_today: {
      label: "Reviews Submitted Today",
      value: String(reviewsSubmittedToday),
    },
  };

  return {
    ranges,
    users: {
      total: dashboardData.stats.totalUsers,
      buyers: dashboardData.stats.totalBuyers,
      sellers: dashboardData.stats.totalSellers,
      admins: dashboardData.stats.totalAdmins,
      blocked: blockedUsersCount,
      active: Math.max(0, dashboardData.stats.totalUsers - blockedUsersCount),
    },
    products: {
      ...productCounts,
      productsApprovedToday: null as number | null,
      productsRejectedToday: null as number | null,
    },
    ordersAndRevenue: {
      today: { counts: todayCounts, byCurrency: todayBuckets },
      thisMonth: {
        counts: sumBucketCounts(thisMonthBuckets),
        byCurrency: thisMonthBuckets,
      },
      lastMonth: {
        counts: sumBucketCounts(lastMonthBuckets),
        byCurrency: lastMonthBuckets,
      },
      allTime: { counts: allTimeCounts, byCurrency: allTimeBuckets },
      monthlyRevenueTrends: dashboardData.monthlyRevenueStats,
      categoryDistribution: dashboardData.categoryDistribution,
    },
    sellerApplications,
    payments: {
      supportedStatuses: ["paid", "pending", "failed", "cancelled"],
      countsByStatus: paymentCountsByStatus,
      breakdownByStatusAndCurrency: paymentAmountsByStatusAndCurrency,
      refundedSupported: false,
    },
    reviews: {
      total: activeReviews + removedReviews,
      active: activeReviews,
      removed: removedReviews,
      submittedToday: reviewsSubmittedToday,
      awaitingModerationSupported: false,
    },
    limitationCatalog,
    highlightCatalog,
  };
}

/**
 * Runs role-aware Gemini assistant using strictly verified backend data.
 */
export async function runRoleBasedAiAssistant(params: {
  userId: string;
  role: UserRole;
  message: string;
  history: AiChatTurn[];
  referenceDate?: Date;
}): Promise<AiAssistantResult> {
  const { userId, role, message, history, referenceDate } = params;
  const historyBlock = formatConversationHistory(history);

  if (role === "buyer") {
    const buyerData = await buildBuyerAiData(userId, referenceDate);
    const systemInstruction = [
      "You are PixelMart's Buyer AI Assistant.",
      "Rules:",
      "1. Answer ONLY using the verified JSON data provided. Never invent product IDs, prices, ratings, or orders.",
      "2. Only recommend products from approvedProducts (all non-approved items are already excluded).",
      "3. Distinguish between product catalog questions and the buyer's own purchase history.",
      "4. If the catalog or order list does not contain a match, clearly state so.",
      "5. Respond strictly as JSON with shape:",
      '{"answer": "clear natural language response", "recommendedProducts": [{"productId": "exact _id", "reason": "short reason"}], "highlightKeys": ["up to 4 keys from availableHighlightKeys"]}',
    ].join("\n");

    const userPrompt = [
      `Business Timezone: ${buyerData.ranges.timezone} (Today: ${buyerData.ranges.todayLabel})`,
      `Available highlightKeys: ${JSON.stringify(Object.keys(buyerData.highlightCatalog))}`,
      `Conversation History:\n${historyBlock}`,
      `Current Question: "${message}"`,
      `Verified Buyer & Catalog Context:\n${JSON.stringify({
        categoryCounts: buyerData.categoryCounts,
        buyerStats: {
          ...buyerData.buyerStats,
          spentFormatted: buyerData.spentDisplay,
        },
        buyerOrders: buyerData.buyerOrders,
        buyerReviews: buyerData.buyerReviews,
        approvedProducts: buyerData.approvedProducts.map((p) => ({
          _id: String(p._id),
          title: p.title,
          categoryName: p.categoryName,
          regularPrice: p.regularPrice,
          discountPrice: p.discountPrice,
          effectivePrice: p.effectivePrice,
          fileType: p.fileType,
          fileSizeLabel: p.fileSizeLabel,
          averageRating: p.averageRating,
          reviewCount: p.reviewCount,
          totalSales: p.totalSales,
          tags: p.tags,
          sellerName: p.sellerName,
          shortDescription: p.shortDescription,
        })),
      })}`,
    ].join("\n\n");

    const aiReply = await callStructuredAiProvider<AiModelStructuredReply>({
      systemInstruction,
      userPrompt,
    });

    const productMap = new Map(
      buyerData.approvedProducts.map((p) => [String(p._id), p as unknown as Record<string, unknown>])
    );
    const seenIds = new Set<string>();
    const recommendations = (aiReply.recommendedProducts ?? [])
      .filter((rec) => {
        if (!rec?.productId || typeof rec.productId !== "string") return false;
        if (!productMap.has(rec.productId) || seenIds.has(rec.productId)) return false;
        seenIds.add(rec.productId);
        return true;
      })
      .slice(0, 4)
      .map((rec) => ({
        reason: rec.reason || "Matched to your requirements from approved catalog.",
        product: productMap.get(rec.productId!)!,
      }));

    return {
      role: "buyer",
      timezone: buyerData.ranges.timezone,
      dateLabel: buyerData.ranges.todayLabel,
      answer:
        aiReply.answer ||
        "Here is what I found in PixelMart's verified catalog and your buyer account.",
      highlights: selectHighlights(buyerData.highlightCatalog, aiReply.highlightKeys, [
        "approved_catalog_count",
        "total_purchases",
        "downloadable_products",
        "total_spent",
      ]),
      recommendations,
      limitations: [],
    };
  }

  if (role === "seller") {
    const sellerData = await buildSellerAiData(userId, referenceDate);
    const systemInstruction = [
      "You are PixelMart's Seller Business AI Assistant.",
      "Rules:",
      "1. Answer ONLY using the verified seller metrics provided. Never calculate new totals outside the given numbers.",
      "2. Clearly distinguish gross sales (100%), platform commission (10%), and seller net earnings (90%).",
      "3. Clearly distinguish unique orders from product units sold.",
      "4. Only paid orders count toward sales and earnings.",
      "5. Do not invent product recommendations or marketplace-wide data you were not given.",
      "6. Respond strictly as JSON with shape:",
      '{"answer": "clear concise business answer", "highlightKeys": ["up to 4 keys from availableHighlightKeys"]}',
    ].join("\n");

    const userPrompt = [
      `Business Timezone: ${sellerData.ranges.timezone} (Today: ${sellerData.ranges.todayLabel}, This Month: ${sellerData.ranges.thisMonthLabel}, Last Month: ${sellerData.ranges.lastMonthLabel})`,
      `Available highlightKeys: ${JSON.stringify(Object.keys(sellerData.highlightCatalog))}`,
      `Conversation History:\n${historyBlock}`,
      `Current Question: "${message}"`,
      `Verified Seller Analytics:\n${JSON.stringify({
        productStats: sellerData.dashboardStats,
        productsByStatus: sellerData.productsByStatus,
        today: sellerData.today,
        thisMonth: sellerData.thisMonth,
        lastMonth: sellerData.lastMonth,
        allTime: sellerData.allTime,
        monthComparison: sellerData.monthComparison,
        monthlyTrends: sellerData.monthlyStats,
        topProductsThisMonth: sellerData.topProductsThisMonth,
        topRevenueProductsAllTime: sellerData.topRevenueProductsAllTime,
        highestSalesProduct: sellerData.highestSalesProduct,
        bestRatedProduct: sellerData.bestRatedProduct,
      })}`,
    ].join("\n\n");

    const aiReply = await callStructuredAiProvider<AiModelStructuredReply>({
      systemInstruction,
      userPrompt,
    });

    return {
      role: "seller",
      timezone: sellerData.ranges.timezone,
      dateLabel: sellerData.ranges.todayLabel,
      answer:
        aiReply.answer ||
        "Here are your verified seller sales, earnings, and product metrics.",
      highlights: selectHighlights(sellerData.highlightCatalog, aiReply.highlightKeys, [
        "today_net_earnings",
        "month_net_earnings",
        "all_time_net_earnings",
        "approved_products",
      ]),
      recommendations: [],
      limitations: [],
    };
  }

  // Admin role
  const adminData = await buildAdminAiData(referenceDate);
  const systemInstruction = [
    "You are PixelMart's Admin Operations AI Assistant.",
    "Rules:",
    "1. Answer ONLY using the verified marketplace-wide data provided.",
    "2. Never invent missing audit metrics. If the user asks about products approved/rejected today, refunded payments, or reviews awaiting moderation, explicitly cite the matching limitation from limitationCatalog and include its key in limitationKeys.",
    "3. Distinguish gross revenue, platform commission (10%), and seller net share (90%).",
    "4. Never expose sensitive payment tokens, session IDs, or personal emails.",
    "5. Respond strictly as JSON with shape:",
    '{"answer": "clear concise admin answer", "highlightKeys": ["up to 4 keys from availableHighlightKeys"], "limitationKeys": ["matching keys from availableLimitationKeys if relevant"]}',
  ].join("\n");

  const userPrompt = [
    `Business Timezone: ${adminData.ranges.timezone} (Today: ${adminData.ranges.todayLabel}, This Month: ${adminData.ranges.thisMonthLabel}, Last Month: ${adminData.ranges.lastMonthLabel})`,
    `Available highlightKeys: ${JSON.stringify(Object.keys(adminData.highlightCatalog))}`,
    `Available limitationKeys: ${JSON.stringify(adminData.limitationCatalog)}`,
    `Conversation History:\n${historyBlock}`,
    `Current Question: "${message}"`,
    `Verified Admin Marketplace Analytics:\n${JSON.stringify({
      users: adminData.users,
      products: adminData.products,
      ordersAndRevenue: adminData.ordersAndRevenue,
      sellerApplications: adminData.sellerApplications,
      payments: adminData.payments,
      reviews: adminData.reviews,
    })}`,
  ].join("\n\n");

  const aiReply = await callStructuredAiProvider<AiModelStructuredReply>({
    systemInstruction,
    userPrompt,
  });

  // Ensure relevant limitations are surfaced deterministically if asked OR returned by Gemini
  const lowerMsg = message.toLowerCase();
  const autoLimitationKeys = new Set<string>(
    (aiReply.limitationKeys ?? []).filter((k) => k in adminData.limitationCatalog)
  );
  if (
    (lowerMsg.includes("approved today") ||
      lowerMsg.includes("rejected today") ||
      lowerMsg.includes("product moderation")) &&
    !lowerMsg.includes("seller application")
  ) {
    autoLimitationKeys.add("product_moderation_today");
  }
  if (lowerMsg.includes("refund")) {
    autoLimitationKeys.add("refunded_payments");
  }
  if (lowerMsg.includes("awaiting moderation") || lowerMsg.includes("review")) {
    if (lowerMsg.includes("awaiting") || lowerMsg.includes("pending") || lowerMsg.includes("moderation")) {
      autoLimitationKeys.add("reviews_awaiting_moderation");
    }
  }

  const limitations = Array.from(autoLimitationKeys).map(
    (key) => adminData.limitationCatalog[key as keyof typeof adminData.limitationCatalog]
  );

  return {
    role: "admin",
    timezone: adminData.ranges.timezone,
    dateLabel: adminData.ranges.todayLabel,
    answer:
      aiReply.answer ||
      "Here are the verified marketplace-wide statistics and moderation counts.",
    highlights: selectHighlights(adminData.highlightCatalog, aiReply.highlightKeys, [
      "today_gross_revenue",
      "today_platform_commission",
      "pending_products",
      "pending_seller_apps",
    ]),
    recommendations: [],
    limitations,
  };
}
