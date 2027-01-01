//
// Copyright © 2022-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
//

import fs from 'node:fs'
import path from 'node:path'
import _ from 'lodash'
import webpackModule from 'webpack'
import pathutil from './lib/util/pathutil.js'
import logger from './lib/util/logger.js'

var log = logger.createLogger('webpack:config')

// Writes the compilation hash next to the bundles. The UI has the same value as
// `__webpack_hash__`, and the app unit serves this file, so open tabs can tell a new UI was deployed.
class BuildHashPlugin {
  apply(compiler: webpackModule.Compiler) {
    compiler.hooks.thisCompilation.tap('StfBuildHash', function(compilation) {
      compilation.hooks.processAssets.tap({
        name: 'StfBuildHash'
        , stage: webpackModule.Compilation.PROCESS_ASSETS_STAGE_REPORT
      }, function() {
        compilation.emitAsset('build.json',
          new compiler.webpack.sources.RawSource(JSON.stringify({hash: compilation.hash})))
      })
    })
  }
}

const deviceBodyArt = path.join(import.meta.dirname,
  'node_modules/html5-device-mockups/device-mockups')

// Puts the pictures of the device bodies next to the bundles. Only the ones in use are loaded.
class DeviceBodiesPlugin {
  apply(compiler: webpackModule.Compiler) {
    compiler.hooks.thisCompilation.tap('StfDeviceBodies', function(compilation) {
      compilation.hooks.processAssets.tap({
        name: 'StfDeviceBodies'
        , stage: webpackModule.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL
      }, function() {
        // eslint-disable-next-line no-sync
        const list = fs.readFileSync(
          pathutil.resource('app/src/core/device-bodies/bodies.json'), 'utf8')
        const bodies = JSON.parse(list) as {mask?: string, colors: {art: string}[]}[]
        for (const {mask, colors} of bodies) {
          for (const file of [...colors.map((color) => color.art), ...mask ? [mask] : []]) {
            // eslint-disable-next-line no-sync
            const art = fs.readFileSync(path.join(deviceBodyArt, file))
            compilation.emitAsset(`device-bodies/${file}`,
              new compiler.webpack.sources.RawSource(art))
          }
        }
      })
    })
  }
}

export var webpack: webpackModule.Configuration = {
    mode: 'production'
    , context: import.meta.dirname
    , cache: true
    , entry: {
        app: pathutil.resource('app/src/entries/app.tsx')
        , authldap: pathutil.resource('app/src/entries/auth-ldap.tsx')
        , authmock: pathutil.resource('app/src/entries/auth-mock.tsx')
      }
    , output: {
        path: pathutil.resource('build')
        , publicPath: '/static/app/build/'
        , filename: 'entry/[name].entry.js'
        , chunkFilename: '[id].[contenthash].chunk.js'
        , assetModuleFilename: 'assets/[contenthash][ext]'
    }
    , stats: {
        colors: true
    }
    , performance: {
        hints: false
    }
    , resolve: {
        extensions: ['.tsx', '.ts', '.js', '.json']
        , alias: {
            '@': pathutil.resource('app/src')
        }
    }
    , module: {
        rules: [
          {
            test: /\.[jt]sx?$/i
            , exclude: /node_modules/
            , loader: 'esbuild-loader'
            , options: {
                target: 'es2020'
                , jsx: 'automatic'
                , tsconfig: pathutil.resource('app/tsconfig.json')
            }
          }
          , {
            test: /\.css$/i
            , use: [
                'style-loader'
                , {
                  loader: 'css-loader'
                  , options: {
                      modules: {
                        auto: true
                        , namedExport: false
                        , exportLocalsConvention: 'as-is'
                        , localIdentName: '[name]__[local]--[hash:base64:5]'
                      }
                  }
                }
            ]
          }
          , {test: /\.(jpg|png|gif)$/i
            , type: 'asset'
            , parser: {dataUrlCondition: {maxSize: 1000}}}
          , {test: /\.(svg|eot|woff2?|otf|ttf)$/i, type: 'asset/resource'}
        ]
    }
    , plugins: [
        new BuildHashPlugin()
        , new DeviceBodiesPlugin()
        , new webpackModule.ProgressPlugin(_.throttle(
          function(progress: number, message: string) {
            var msg
            if (message) {
              msg = message
            }
            else {
              msg = progress >= 1 ? 'complete' : 'unknown'
            }
            log.info('Build progress %d%% (%s)', Math.floor(progress * 100), msg)
          }
          , 1000
        ))
    ]
}

export var webpackServer: webpackModule.Configuration = {
      mode: 'development'
      , plugins: [
        new webpackModule.LoaderOptionsPlugin({
          debug: true
        })
      ]
      , devtool: 'eval-cheap-module-source-map'
      , stats: {
          colors: true
      }
}
