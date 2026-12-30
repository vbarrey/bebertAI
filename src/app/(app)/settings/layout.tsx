import { ReactNode } from "react";

export default function SettingsLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // Relative: the hidden native inputs of the Radix fields (absolute) stay inside its scroll.
    <div className="relative h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl p-4">{children}</div>
    </div>
  );
}
