import path from 'path'
import withBundleAnalyzer from '@next/bundle-analyzer'
import withPWAInit from '@ducanh2912/next-pwa'
import { getSource } from './scripts/source.mjs'

// `yarn build:swarm`: scripts/relocate-export.mjs then makes the export work below any path
const isSwarmBuild = process.env.SWARM_BUILD === 'true'

const source = getSource()

const withPWA = withPWAInit({
  dest: 'public',
  // On Swarm a release never changes, and at /bzz/<reference>/ a node serves other sites on the same origin
  disable: isSwarmBuild,
  workboxOptions: {
    mode: 'production',
  },
  reloadOnOnline: false,
  /* Do not precache anything */
  publicExcludes: ['**/*'],
  buildExcludes: [/./],
})

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export', // static site export

  env: { NEXT_PUBLIC_RELEASE_DATE: source.date, NEXT_PUBLIC_SOURCE_COMMIT: source.commit },

  // Else each build has a random one, which is in every page. Ad blockers can take "ad" in a path for an ad
  generateBuildId: () => source.commit.replace(/(a)(d)/gi, '$1-$2') || null,

  ...(isSwarmBuild && { basePath: '/__base__' }),

  trailingSlash: true, // IPFS support

  images: {
    unoptimized: true,
  },

  reactStrictMode: false,
  productionBrowserSourceMaps: !isSwarmBuild,
  eslint: {
    dirs: ['src'],
  },
  experimental: {
    optimizePackageImports: [
      '@mui/material',
      '@mui/icons-material',
      'lodash',
      'date-fns',
      '@sentry/react',
      '@gnosis.pm/zodiac',
    ],
  },
  webpack(config) {
    config.module.rules.push({
      test: /\.svg$/i,
      issuer: { and: [/\.(js|ts|md)x?$/] },
      use: [
        {
          loader: '@svgr/webpack',
          options: {
            prettier: false,
            svgo: false,
            svgoConfig: {
              plugins: [
                {
                  name: 'preset-default',
                  params: {
                    overrides: { removeViewBox: false },
                  },
                },
              ],
            },
            titleProp: true,
          },
        },
      ],
    })

    config.resolve.alias = {
      ...config.resolve.alias,
      'bn.js': path.resolve('./node_modules/bn.js/lib/bn.js'),
      'mainnet.json': path.resolve('./node_modules/@ethereumjs/common/dist.browser/genesisStates/mainnet.json'),
    }

    return config
  },
}

export default withBundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
})(withPWA(nextConfig))
