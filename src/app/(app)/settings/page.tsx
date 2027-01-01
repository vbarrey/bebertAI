import type { Metadata } from "next";

import { AppearanceCard, DeleteAccountCard, GoogleDriveCard, PasswordCard, ProfileCard } from "@/components/settings/account/AccountCards";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "Mon compte" };

export default async function AccountPage() {
  const user = await requireUser();

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-xl">Mon compte</h2>
      <ProfileCard name={user.name} email={user.email} />
      <PasswordCard email={user.email} />
      <AppearanceCard />
      <GoogleDriveCard />
      <DeleteAccountCard email={user.email} />
    </div>
  );
}
