"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/admin/indexation", label: "Indexation" },
  { href: "/admin/fournisseurs", label: "Fournisseurs et modèles" },
  { href: "/admin/pipeline", label: "Pipeline" },
  { href: "/admin/utilisateurs", label: "Utilisateurs" },
  { href: "/admin/evaluation", label: "Évaluation" },
];

export function AdminNav({ className }: { className?: string }) {
  const pathname = usePathname();

  return (
    <nav className={cn("space-y-1", className)}>
      {LINKS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname.startsWith(href) ? "page" : undefined}
          className={cn(
            "flex items-center rounded-md border px-3 py-2 text-sm font-medium transition-colors hover:bg-accent",
            pathname.startsWith(href) && "bg-accent",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
