import path from 'path'
import {defineConfig} from '@playwright/test'
import base from '../playwright.config.ts'

// Checks that need the fake devices of the integration job. They have a config of their own
// because the Android legs run everything the main one finds, and results of their own so
// that they do not overwrite report.json of the main suite.
const results = path.resolve(__dirname, '../../../test-results/playwright/device-less')

export default defineConfig(base, {
  testDir: __dirname
, testIgnore: []
, timeout: 60000
, expect: {timeout: 15000}
, reporter: [
    ['list']
  , ['json', {outputFile: path.join(results, 'report.json')}]
  , ['html', {outputFolder: path.join(results, 'html'), open: 'never'}]
  ]
, outputDir: path.join(results, 'artifacts')
})
