/** @type {import('next').NextConfig} */
const nextConfig = {
  // Enable React strict mode for development
  reactStrictMode: true,
  // Next supplies the same build ID to the browser and server compilers.
  webpack(config, { buildId, webpack }) {
    config.plugins.push(new webpack.DefinePlugin({
      'process.env.POS_BUILD_ID': JSON.stringify(buildId),
    }));
    return config;
  },
  // Keep development chunks separate from output produced by `next build`.
  distDir: process.env.NEXT_DIST_DIR || (process.env.NODE_ENV === 'development' ? '.next-dev' : '.next'),
};

module.exports = nextConfig;
