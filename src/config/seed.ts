import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { env } from "./env.js";
import { getAuth } from "../lib/auth.js";
import { getPrivateStorage, type PrivateStorageProvider } from "../lib/storage.js";
import { CategoryModel } from "../models/Category.model.js";
import { ProductModel } from "../models/Product.model.js";
import { UserModel } from "../models/User.model.js";

const DEFAULT_CATEGORIES = [
  {
    name: "Website Templates",
    slug: "website-templates",
    description: "Production-ready Next.js, React, SaaS landing pages, and HTML templates.",
    icon: "LayoutTemplate",
  },
  {
    name: "UI Kits",
    slug: "ui-kits",
    description: "Figma, Sketch, and Tailwind CSS component libraries and design systems.",
    icon: "Palette",
  },
  {
    name: "Source Code",
    slug: "source-code",
    description: "Full-stack starter kits, API boilerplates, CLI tools, and scripts.",
    icon: "Code2",
  },
  {
    name: "Graphics & Illustrations",
    slug: "graphics-illustrations",
    description: "Vector illustrations, 3D asset packs, textures, and brand kits.",
    icon: "Shapes",
  },
  {
    name: "E-Books & Guides",
    slug: "ebooks-guides",
    description: "Technical handbooks, UI/UX playbooks, and engineering study guides.",
    icon: "BookOpen",
  },
  {
    name: "Presentation Templates",
    slug: "presentation-templates",
    description: "Pitch decks, investor slides, and keynote/PowerPoint templates.",
    icon: "Presentation",
  },
];

const DEMO_SELLERS = [
  {
    key: "pixelforge",
    name: "Avery Chen",
    email: "demo-seller-pixelforge@example.com",
    image:
      "https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=256&q=80",
    bio: "Product designer and Next.js engineer building reusable marketplace kits.",
    storeName: "PixelForge Studio",
    storeDescription:
      "Independent studio crafting production-ready Next.js kits, UI systems, and launch-ready design assets.",
  },
  {
    key: "northstar",
    name: "Maya Patel",
    email: "demo-seller-northstar@example.com",
    image:
      "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=256&q=80",
    bio: "Full-stack developer and technical writer sharing practical engineering resources.",
    storeName: "Northstar Labs",
    storeDescription:
      "Practical source code, engineering guides, and presentation templates for modern product teams.",
  },
] as const;

const DEMO_PRODUCTS = [
  {
    slug: "saasflow-nextjs-admin-kit",
    title: "SaaSFlow Next.js 16 Admin Kit",
    categorySlug: "website-templates",
    sellerKey: "pixelforge",
    shortDescription:
      "Production-ready Next.js admin dashboard with auth, analytics, billing, and CRUD screens.",
    fullDescription:
      "SaaSFlow is a complete Next.js 16 admin starter built for modern SaaS products. It includes responsive dashboard layouts, role-based navigation, analytics widgets, billing screens, table tooling, authentication flows, and reusable Tailwind CSS components. Every screen is typed with TypeScript and organized for rapid customization.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80",
    previewImages: [
      "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=1200&q=80",
    ],
    regularPrice: 79,
    discountPrice: 59,
    tags: ["nextjs", "typescript", "tailwind", "dashboard", "admin"],
    fileExtension: "zip",
    fileName: "saasflow-nextjs-admin-kit.zip",
    totalSales: 42,
    assetContent:
      "PixelMart demo asset: SaaSFlow Next.js 16 Admin Kit\nIncludes dashboard templates, components, and setup guide.",
  },
  {
    slug: "lumina-ui-design-system",
    title: "Lumina UI Design System",
    categorySlug: "ui-kits",
    sellerKey: "pixelforge",
    shortDescription:
      "A polished Figma design system with tokens, components, and responsive page patterns.",
    fullDescription:
      "Lumina is a comprehensive UI design system for product teams. It ships with color and typography tokens, reusable component libraries, responsive layout patterns, form states, data visualization styles, and handoff notes for designers and developers.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1558655146-d09347e92766?auto=format&fit=crop&w=1200&q=80",
    previewImages: [
      "https://images.unsplash.com/photo-1558655146-d09347e92766?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1561070791-2526d30994b5?auto=format&fit=crop&w=1200&q=80",
    ],
    regularPrice: 49,
    discountPrice: 39,
    tags: ["figma", "design-system", "ui", "components"],
    fileExtension: "fig",
    fileName: "lumina-ui-design-system.fig",
    totalSales: 35,
    assetContent:
      "PixelMart demo asset: Lumina UI Design System\nIncludes design tokens, components, and usage notes.",
  },
  {
    slug: "mern-commerce-starter",
    title: "MERN Commerce Starter",
    categorySlug: "source-code",
    sellerKey: "northstar",
    shortDescription:
      "Full-stack commerce boilerplate with Stripe checkout, admin tools, and secure auth.",
    fullDescription:
      "MERN Commerce Starter provides a production-oriented foundation for digital and physical storefronts. It covers product management, cart and checkout flows, Stripe integration, order fulfillment, role-based access control, and deployment documentation.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=1200&q=80",
    previewImages: [
      "https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1516321318423-f06f85e504b3?auto=format&fit=crop&w=1200&q=80",
    ],
    regularPrice: 99,
    discountPrice: null,
    tags: ["react", "nodejs", "mongodb", "stripe", "ecommerce"],
    fileExtension: "zip",
    fileName: "mern-commerce-starter.zip",
    totalSales: 28,
    assetContent:
      "PixelMart demo asset: MERN Commerce Starter\nIncludes backend, frontend, environment examples, and setup docs.",
  },
  {
    slug: "aurora-3d-icon-pack",
    title: "Aurora 3D Icon Pack",
    categorySlug: "graphics-illustrations",
    sellerKey: "pixelforge",
    shortDescription:
      "60 glossy 3D icons in editable formats for SaaS landing pages and product UI.",
    fullDescription:
      "Aurora is a collection of 60 modern 3D icons covering analytics, commerce, communication, security, and productivity themes. Assets are organized by category with transparent backgrounds and consistent lighting for effortless use in landing pages and dashboards.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=1200&q=80",
    previewImages: [
      "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1634017839464-5c339ebe3cb4?auto=format&fit=crop&w=1200&q=80",
    ],
    regularPrice: 39,
    discountPrice: 29,
    tags: ["3d", "icons", "illustrations", "branding"],
    fileExtension: "zip",
    fileName: "aurora-3d-icon-pack.zip",
    totalSales: 21,
    assetContent:
      "PixelMart demo asset: Aurora 3D Icon Pack\nIncludes 60 categorized 3D icons and license notes.",
  },
  {
    slug: "frontend-interview-playbook",
    title: "Frontend Interview Playbook",
    categorySlug: "ebooks-guides",
    sellerKey: "northstar",
    shortDescription:
      "A concise guide to frontend interviews with system design and JavaScript exercises.",
    fullDescription:
      "The Frontend Interview Playbook walks through modern interview preparation with practical chapters on JavaScript fundamentals, React architecture, browser performance, accessibility, and frontend system design. Includes worked examples and structured practice prompts.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1524995997946-a1c2e315a42f?auto=format&fit=crop&w=1200&q=80",
    previewImages: [
      "https://images.unsplash.com/photo-1524995997946-a1c2e315a42f?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1516979187457-637abb4f9353?auto=format&fit=crop&w=1200&q=80",
    ],
    regularPrice: 19,
    discountPrice: null,
    tags: ["ebook", "javascript", "interview", "frontend"],
    fileExtension: "pdf",
    fileName: "frontend-interview-playbook.pdf",
    totalSales: 17,
    assetContent:
      "PixelMart demo asset: Frontend Interview Playbook\nIncludes interview chapters, exercises, and reference notes.",
  },
  {
    slug: "startup-pitch-deck-template",
    title: "Startup Pitch Deck Template",
    categorySlug: "presentation-templates",
    sellerKey: "northstar",
    shortDescription:
      "An investor-ready pitch deck with 24 editable slides, metrics layouts, and icons.",
    fullDescription:
      "Startup Pitch Deck Template gives founders a clear narrative structure for fundraising conversations. It includes problem, solution, market, traction, roadmap, team, and ask slides with clean layouts, editable charts, and consistent visual styling.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1557804506-669a67965ba0?auto=format&fit=crop&w=1200&q=80",
    previewImages: [
      "https://images.unsplash.com/photo-1557804506-669a67965ba0?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1542744173-8e7e53415bb0?auto=format&fit=crop&w=1200&q=80",
    ],
    regularPrice: 35,
    discountPrice: 25,
    tags: ["pitch-deck", "startup", "presentation", "template"],
    fileExtension: "pptx",
    fileName: "startup-pitch-deck-template.pptx",
    totalSales: 12,
    assetContent:
      "PixelMart demo asset: Startup Pitch Deck Template\nIncludes 24 editable investor presentation slides.",
  },
] as const;

type DemoProduct = (typeof DEMO_PRODUCTS)[number];

function formatDemoFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

async function writeDemoAsset(
  storage: PrivateStorageProvider,
  demo: DemoProduct
): Promise<void> {
  const assetBuffer = Buffer.from(demo.assetContent, "utf8");
  const storageKey = `${demo.slug}-demo.${demo.fileExtension}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixelmart-demo-"));
  const tempFilePath = path.join(tempDir, `${demo.slug}.${demo.fileExtension}`);

  try {
    fs.writeFileSync(tempFilePath, assetBuffer);
    await storage.putFile({
      storageKey,
      tempFilePath,
      contentType: "application/octet-stream",
    });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Backfills demo product assets into the active private storage (e.g. GridFS
 * on Vercel) when the product records already exist in MongoDB but their
 * local development files are unavailable on the serverless filesystem.
 */
export async function ensureDemoProductAssets(
  storage: PrivateStorageProvider = getPrivateStorage(),
  demoProductExists: (slug: string, storageKey: string) => Promise<boolean> = async (
    slug,
    storageKey
  ) => Boolean(await ProductModel.exists({ slug, fileStorageKey: storageKey }))
): Promise<number> {
  let restoredCount = 0;

  for (const demo of DEMO_PRODUCTS) {
    const storageKey = `${demo.slug}-demo.${demo.fileExtension}`;
    if (await storage.exists(storageKey)) {
      continue;
    }
    if (!(await demoProductExists(demo.slug, storageKey))) {
      continue;
    }
    await writeDemoAsset(storage, demo);
    restoredCount += 1;
  }

  return restoredCount;
}

export async function seedDemoProducts(): Promise<number> {
  const categories = await CategoryModel.find({ isActive: true })
    .select("_id name slug")
    .lean();
  if (categories.length === 0) {
    return 0;
  }

  const categoryBySlug = new Map(categories.map((category) => [category.slug, category]));
  const sellerByKey = new Map<
    string,
    { _id: (typeof categories)[number]["_id"]; name: string; storeName: string }
  >();

  for (const seller of DEMO_SELLERS) {
    let sellerDoc = await UserModel.findOne({ email: seller.email });
    if (!sellerDoc) {
      sellerDoc = await UserModel.create({
        name: seller.name,
        email: seller.email,
        emailVerified: true,
        image: seller.image,
        role: "seller",
        accountStatus: "active",
        bio: seller.bio,
        storeName: seller.storeName,
        storeDescription: seller.storeDescription,
        sellerApplication: {
          status: "approved",
          storeName: seller.storeName,
          storeDescription: seller.storeDescription,
          submittedAt: new Date(),
          reviewedAt: new Date(),
          reviewedBy: "system-seed",
        },
      });
    } else {
      sellerDoc.name = seller.name;
      sellerDoc.image = seller.image;
      sellerDoc.role = "seller";
      sellerDoc.accountStatus = "active";
      sellerDoc.bio = seller.bio;
      sellerDoc.storeName = seller.storeName;
      sellerDoc.storeDescription = seller.storeDescription;
      await sellerDoc.save();
    }

    sellerByKey.set(seller.key, {
      _id: sellerDoc._id,
      name: sellerDoc.name,
      storeName: sellerDoc.storeName || seller.name,
    });
  }

  const storage = getPrivateStorage();
  let seededCount = 0;

  for (const demo of DEMO_PRODUCTS) {
    const category = categoryBySlug.get(demo.categorySlug) ?? categories[0];
    const seller = sellerByKey.get(demo.sellerKey);
    if (!category || !seller) {
      continue;
    }

    const assetBuffer = Buffer.from(demo.assetContent, "utf8");
    const storageKey = `${demo.slug}-demo.${demo.fileExtension}`;

    await writeDemoAsset(storage, demo);

    const effectivePrice = demo.discountPrice ?? demo.regularPrice;
    const result = await ProductModel.updateOne(
      { slug: demo.slug },
      {
        $setOnInsert: {
          title: demo.title,
          slug: demo.slug,
          categoryId: category._id,
          categoryName: category.name,
          sellerId: seller._id,
          sellerName: seller.storeName || seller.name,
          shortDescription: demo.shortDescription,
          fullDescription: demo.fullDescription,
          thumbnailUrl: demo.thumbnailUrl,
          previewImages: [...demo.previewImages],
          fileStorageKey: storageKey,
          fileName: demo.fileName,
          fileType: demo.fileExtension.toUpperCase(),
          fileSizeBytes: assetBuffer.length,
          fileSizeLabel: formatDemoFileSize(assetBuffer.length),
          regularPrice: demo.regularPrice,
          discountPrice: demo.discountPrice,
          effectivePrice,
          tags: [...demo.tags],
          status: "approved",
          rejectionReason: "",
          totalSales: demo.totalSales,
          averageRating: 0,
          reviewCount: 0,
        },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );

    if (result.upsertedCount > 0) {
      seededCount += 1;
    }
  }

  return seededCount;
}

let startupSeedPromise: Promise<void> | null = null;
let startupSeedCompleted = false;

export function isValidAdminPassword(password: string): boolean {
  return (
    typeof password === "string" &&
    password.length >= 6 &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password)
  );
}

async function executeStartupSeed(): Promise<void> {
  const existingCount = await CategoryModel.countDocuments();
  if (existingCount === 0) {
    await CategoryModel.insertMany(DEFAULT_CATEGORIES, { ordered: false }).catch((err) => {
      // Ignore duplicate-key races if another cold-start instance seeded concurrently
      if (!String(err?.message ?? "").includes("E11000")) {
        throw err;
      }
    });
    console.log("Seeded default PixelMart categories.");
  }

  if (env.seedDemoProducts) {
    const existingProducts = await ProductModel.countDocuments();
    if (existingProducts === 0) {
      try {
        const seededProducts = await seedDemoProducts();
        if (seededProducts > 0) {
          console.log(`Seeded ${seededProducts} demo products.`);
        }
      } catch (error) {
        console.error("Demo product seed skipped:", error);
      }
    }
  }

  try {
    const restoredAssets = await ensureDemoProductAssets();
    if (restoredAssets > 0) {
      console.log(
        `Backfilled ${restoredAssets} demo product assets into ${env.storageDriver} storage.`
      );
    }
  } catch (error) {
    console.error("Demo product asset backfill skipped:", error);
  }

  if (env.seedAdminEmail && env.seedAdminPassword) {
    if (!isValidAdminPassword(env.seedAdminPassword)) {
      console.error(
        "Admin seed skipped: SEED_ADMIN_PASSWORD must be at least 6 characters and include at least one uppercase and one lowercase letter."
      );
      return;
    }

    const existingAdmin = await UserModel.findOne({ role: "admin" }).lean();
    if (!existingAdmin) {
      const existingUser = await UserModel.findOne({
        email: env.seedAdminEmail.toLowerCase(),
      });
      if (existingUser) {
        existingUser.role = "admin";
        existingUser.accountStatus = "active";
        await existingUser.save();
        console.log(`Promoted configured admin account (${env.seedAdminEmail}).`);
      } else {
        const auth = getAuth();
        if (auth) {
          await auth.api.signUpEmail({
            body: {
              name: "PixelMart Admin",
              email: env.seedAdminEmail,
              password: env.seedAdminPassword,
            },
          });
          await UserModel.updateOne(
            { email: env.seedAdminEmail.toLowerCase() },
            { $set: { role: "admin", accountStatus: "active" } }
          );
          console.log(`Seeded configured admin account (${env.seedAdminEmail}).`);
        }
      }
    }
  }
}

/**
 * Ensures default categories and optional admin seed run at most once per warm instance.
 */
export async function runStartupSeed(): Promise<void> {
  if (startupSeedCompleted) {
    return;
  }
  if (!startupSeedPromise) {
    startupSeedPromise = executeStartupSeed()
      .then(() => {
        startupSeedCompleted = true;
      })
      .catch((error) => {
        startupSeedPromise = null;
        throw error;
      });
  }
  await startupSeedPromise;
}
