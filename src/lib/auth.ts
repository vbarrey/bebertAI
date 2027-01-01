// Never in a browser bundle: importing it from a Client Component fails the build.
import "server-only";

import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { admin } from "better-auth/plugins";

import { deleteUserData, isLastAdmin } from "@/lib/account";
import { sendEmail } from "@/lib/email";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";

// Secret from BETTER_AUTH_SECRET. Sessions last 7 days, extended once a day while the app is used.
export const auth = betterAuth({
  // The build loads this module without the secret, which is only given at run time (and required at the start of the server).
  ...(process.env.NEXT_PHASE === "phase-production-build" && { secret: "build-only-placeholder-never-used-at-run-time" }),
  baseURL: env.APP_URL,
  database: prismaAdapter(prisma, { provider: "postgresql" }),

  emailAndPassword: {
    enabled: true,
    // Accounts come from invitations only.
    disableSignUp: true,
    // A reset signs out everywhere: whoever knew the old password loses access.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: "Réinitialisation de votre mot de passe",
        text: `Pour choisir un nouveau mot de passe, ouvrez ce lien (valable 1 heure) :\n${url}`,
      });
    },
  },

  // From "Mon compte", with the password: everything the user owns is erased before the user row.
  user: {
    deleteUser: {
      enabled: true,
      beforeDelete: async (user) => {
        if (await isLastAdmin(user.id)) {
          throw new APIError("BAD_REQUEST", { code: "LAST_ADMIN", message: "The last admin cannot delete their account" });
        }
        await deleteUserData(user.id);
      },
    },
  },

  // /update-user takes any body: a name left empty (or spaces only) or too long is refused here.
  databaseHooks: {
    user: {
      update: {
        before: async (user) => {
          if ("name" in user && (typeof user.name !== "string" || !user.name.trim() || user.name.length > 100)) {
            throw new APIError("BAD_REQUEST", { code: "INVALID_NAME", message: "Invalid name" });
          }
        },
      },
    },
  },

  // Login attempts limited in production, counters kept across restarts.
  rateLimit: { storage: "database" },

  // nextCookies last: it sets the session cookie from server actions.
  plugins: [admin(), nextCookies()],
});
