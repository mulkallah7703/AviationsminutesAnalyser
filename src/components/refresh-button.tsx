"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";

export function RefreshButton() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      className="h-10 px-4"
      disabled={pending}
      onClick={() =>
        startTransition(() => {
          const next = new URLSearchParams(params);
          next.set("fresh", String(Date.now()));
          router.push(`${pathname}?${next.toString()}`);
        })
      }
    >
      {pending ? "جارٍ التحديث…" : "تحديث"}
    </Button>
  );
}
