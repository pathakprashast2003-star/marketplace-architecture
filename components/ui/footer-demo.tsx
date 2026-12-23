"use client";

import * as React from "react";
import { Aperture, Film, Globe, Instagram, Twitter } from "lucide-react";
import {
  Footer,
  type FooterColumn,
  type FooterLegalLink,
  type SocialLink,
} from "@/components/ui/footer";

export interface KinloFooterProps {
  className?: string;
}

export function KinloFooter({ className }: KinloFooterProps) {
  // No social accounts yet; add them here when they exist.
  const socialLinks: SocialLink[] = [];

  // Absolute links: the footer is shown on every page, not only the home page.
  const columns: FooterColumn[] = [
    {
      title: "Clients",
      links: [
        { name: "Browse creators", href: "/explore" },
        { name: "How it works", href: "/#how" },
        { name: "Pricing", href: "/pricing" },
        { name: "Post a request", href: "/#join" },
      ],
    },
    {
      title: "Creators",
      links: [
        { name: "Claim a founding spot", href: "/signup?intent=creator" },
        { name: "What we look for", href: "/#founding" },
        { name: "Pricing", href: "/pricing" },
        { name: "Log in", href: "/login" },
      ],
    },
  ];

  const legalLinks: FooterLegalLink[] = [
    { name: "Terms", href: "/terms" },
    { name: "Privacy", href: "/privacy" },
  ];

  return (
    <Footer
      className={className}
      brand={{
        name: "kinlo.",
        logo: (
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#09090B] text-[#FFFFFF]">
            <Aperture className="h-[18px] w-[18px] stroke-[2] stroke-[#FFFFFF]" />
          </span>
        ),
        description:
          "Hire reviewed creators and learn from real teachers. Contact them directly. 0% commission.",
      }}
      socialLinks={socialLinks}
      columns={columns}
      copyright="© 2026 Kinlo. All rights reserved."
      legalLinks={legalLinks}
    />
  );
}

export function FooterDemo() {
  return <KinloFooter className="border-t border-slate-200 bg-white" />;
}
