import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { siteConfig } from "@/config/site-config";
import { cn } from "@/lib/utils";

interface BuyButtonProps {
  className?: string;
}

/** The signed-out header CTA. A plain link to the storefront in `routes.external.buy`. */
export const BuyButton = ({ className }: BuyButtonProps) => (
  <Link
    href={routes.external.buy}
    className={cn(buttonVariants({ variant: "default" }), className)}
  >
    {/* `truncate` needs a block-level child: the button is inline-flex, so
        text-overflow does not apply to its anonymous text item. */}
    <span className="truncate">Get {siteConfig.name}</span>
  </Link>
);
