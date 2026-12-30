import { cn } from "@/lib/utils"

// The app name as text: "bebert" then "ai" on a Signal pill, in Outfit 700.
function Logotype({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span className={cn("font-heading font-bold tracking-[-0.03em]", className)} {...props}>
      bebert
      <span className="ml-[0.12em] rounded-[0.25em] bg-signal px-[0.2em] text-signal-foreground">ai</span>
    </span>
  )
}

export { Logotype }
