import type { NextConfig } from "next";

const md = [{ type: 'header' as const, key: 'accept', value: '(.*)text/markdown(.*)' }]

const nextConfig: NextConfig = {
  output: 'standalone',
  // Text (markdown) version of public pages: asked for via Accept: text/markdown or a .md address.
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/', has: md, destination: '/ai-md' },
        { source: '/index.md', destination: '/ai-md' },
        { source: '/:page((?!api/|_next/|ai-md).*)\\.md', destination: '/ai-md' },
        { source: '/:page((?!api/|_next/|ai-md|llms\\.txt).*)', has: md, destination: '/ai-md' },
      ],
      afterFiles: [],
      fallback: [],
    }
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
};

export default nextConfig;
