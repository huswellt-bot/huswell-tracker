import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Pay Box Maker is a popup on Funds now; old links still open Funds.
  redirects: async () => [{ source: "/funds/pay-box-maker", destination: "/funds", permanent: false }],
  images: {
    remotePatterns: [
      new URL("https://www.huswelltrading.com/logo/huswell-logo.png"),
      new URL("https://huswelltrading.com/favicon.ico"),
    ],
  },
};

export default nextConfig;
