import addonA11y from '@storybook/addon-a11y'
import {definePreview} from '@storybook/react-vite'
import {MantineProvider} from '@mantine/core'
import {theme} from '@/ui/theme'
import '@mantine/core/styles.css'

export default definePreview({
  addons: [addonA11y()]
  , parameters: {options: {storySort: {order: ['Primitives', 'Composites']}}}
  , globalTypes: {
    scheme: {
      toolbar: {
        title: 'Colour scheme'
        , dynamicTitle: true
        , items: [{value: 'light', title: 'Light'}, {value: 'dark', title: 'Dark'}]
      }
    }
  }
  , initialGlobals: {scheme: 'light'}
  , decorators: [
    (Story, {globals}) => (
      <MantineProvider theme={theme} forceColorScheme={globals.scheme === 'dark' ? 'dark' : 'light'}>
        <Story />
      </MantineProvider>
    )
  ]
})
