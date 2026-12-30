/**
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  output: "export",
  // The shared runtime inlines a bootstrap script on each exported page.
  // Electron's production CSP permits only scripts loaded from our origin.
  experimental: { turbopackSharedRuntime: false },
};

export default nextConfig;
