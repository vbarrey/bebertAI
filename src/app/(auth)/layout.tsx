import Image from "next/image";
import Link from "next/link";

import { Logotype } from "@/components/ui/logotype";

// The pages reached without a session: sign-in, password reset, invitation, privacy; also the welcome page after the first sign-in.
export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 p-4">
      <div className="flex items-center gap-2 text-2xl" role="img" aria-label="Bebert AI">
        <Image src="/logo.png" alt="" width={28} height={28} className="size-7" />
        <Logotype aria-hidden />
      </div>
      {children}
      <Link href="/confidentialite" className="text-xs text-muted-foreground underline-offset-4 hover:underline">
        Règles de confidentialité
      </Link>
    </main>
  );
}
