import { env } from "./env.js";
import { getAuth } from "../lib/auth.js";
import { CategoryModel } from "../models/Category.model.js";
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
