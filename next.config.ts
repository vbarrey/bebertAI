import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  async redirects() {
    // The documents page became the "Base de connaissance": old links and bookmarks land there.
    return [{ source: "/documents", destination: "/knowledgebase", permanent: false }];
  },
};

export default nextConfig;
