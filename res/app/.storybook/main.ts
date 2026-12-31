import path from 'node:path'
import {defineMain} from '@storybook/react-vite/node'

const app = path.resolve(import.meta.dirname, '..')

export default defineMain({
  stories: ['../src/**/*.stories.tsx']
  , addons: ['@storybook/addon-a11y']
  , framework: '@storybook/react-vite'
  , core: {disableTelemetry: true}
  , staticDirs: [
    {from: './references', to: '/references'}
    , {from: '../../../node_modules/@rogieking/figui3/dist', to: '/figui3'}
    , {from: '../../../node_modules/html5-device-mockups/device-mockups', to: '/static/app/build/device-bodies'}
  ]
  , viteFinal: (config) => ({
    ...config
    , root: app
    , resolve: {...config.resolve, alias: {'@': path.join(app, 'src')}}
  })
})
