import { execFileSync } from 'node:child_process'
import path from 'path'
import withBundleAnalyzer from '@next/bundle-analyzer'
import withPWAInit from '@ducanh2912/next-pwa'

// `yarn build:swarm`: scripts/relocate-export.mjs then makes the export work below any path
const isSwarmBuild = process.env.SWARM_BUILD === 'true'

// Of the commit that is built, so that the same commit gives the same files. Both can be set, also to nothing
const git = (format) => {
  try {
    return execFileSync('git', ['log', '-1', `--format=${format}`], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return ''
  }
}
const NEXT_PUBLIC_RELEASE_DATE = process.env.NEXT_PUBLIC_RELEASE_DATE ?? git('%cs')
const NEXT_PUBLIC_SOURCE_COMMIT = process.env.NEXT_PUBLIC_SOURCE_COMMIT ?? git('%H')
if (process.env.NEXT_PUBLIC_IS_PRODUCTION === 'true' && !NEXT_PUBLIC_RELEASE_DATE) {
  throw new Error('Set NEXT_PUBLIC_RELEASE_DATE: the notice of the modified version needs its date')
}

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

  env: { NEXT_PUBLIC_RELEASE_DATE, NEXT_PUBLIC_SOURCE_COMMIT },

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
