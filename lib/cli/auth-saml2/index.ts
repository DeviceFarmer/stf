/**
* Copyright © 2025 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import type {Argv} from 'yargs'
import type {CommandArgv} from '../../types/cli.js'

var require = createRequire(import.meta.url)

var command = 'auth-saml2'

var describe = 'Start a SAML 2.0 auth unit.'

var builder = function(yargs: Argv) {
  return yargs
    .env('STF_AUTH_SAML2')
    .strict()
    .option('app-url', {
      alias: 'a'
    , describe: 'URL to the app unit.'
    , type: 'string'
    , demand: true
    })
    .option('port', {
      alias: 'p'
    , describe: 'The port to bind to.'
    , type: 'number'
    , default: process.env.PORT || 7120
    })
    .option('saml-id-provider-entry-point-url', {
      describe: 'SAML 2.0 identity provider URL.'
    , type: 'string'
    , default: process.env.SAML_ID_PROVIDER_ENTRY_POINT_URL
    , demand: true
    })
    .option('saml-id-provider-issuer', {
      describe: 'SAML 2.0 identity provider issuer.'
    , type: 'string'
    , default: process.env.SAML_ID_PROVIDER_ISSUER
    , demand: true
    })
    .option('saml-id-provider-audience', {
      describe: 'SAML 2.0 identity provider audience.'
    , type: 'string'
    , default: process.env.SAML_ID_PROVIDER_AUDIENCE
    })
    .option('saml-id-provider-cert-path', {
      describe: 'SAML 2.0 identity provider certificate file path.'
    , type: 'string'
    , default: process.env.SAML_ID_PROVIDER_CERT_PATH
    , demand: true
    })
    .option('saml-id-provider-callback-url', {
      describe: 'SAML 2.0 identity provider callback URL ' +
        'in the form of scheme://host[:port]/auth/saml/callback.'
    , type: 'string'
    , default: process.env.SAML_ID_PROVIDER_CALLBACK_URL
    , demand: true
    })
    .option('saml-id-provider-want-assertions-signed', {
      describe: 'SAML 2.0 identity provider want assertions signed.'
    , type: 'boolean'
    , default: process.env.SAML_ID_PROVIDER_WANT_ASSERTIONS_SIGNED || true
    })
    .option('saml-id-provider-want-authn-response-signed', {
      describe: 'SAML 2.0 identity provider want authentication response messages signed.'
    , type: 'boolean'
    , default: process.env.SAML_ID_PROVIDER_WANT_AUTHN_RESPONSE_SIGNED || true
    })
    .option('saml-id-provider-authn-context', {
      describe: 'SAML 2.0 authentication context classes to request, any of which the ' +
        'identity provider may use. Separate them with commas or repeat the option. Defaults ' +
        'to urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport.'
    , type: 'string'
      // A repeated option arrives as an array, a comma-separated one as a single string.
    , coerce: (value: string | string[]) => ([] as string[]).concat(value)
        .flatMap(item => String(item).split(',')).map(item => item.trim()).filter(Boolean)
    })
    .option('saml-id-provider-disable-requested-authn-context', {
      describe: 'Do not request an authentication context, so the identity provider applies ' +
        'its own policy. Microsoft Entra ID needs this for users who sign in with MFA or ' +
        'without a password.'
    , type: 'boolean'
    })
    .check(function(argv) {
      // The coerce has run, but yargs does not carry its type into check().
      var classes = argv.samlIdProviderAuthnContext as string[] | undefined
      if (classes?.length &&
          argv.samlIdProviderDisableRequestedAuthnContext) {
        throw new Error('Use either --saml-id-provider-authn-context or ' +
          '--saml-id-provider-disable-requested-authn-context, not both.')
      }
      return true
    })
    .option('secret', {
      alias: 's'
    , describe: 'The secret to use for auth JSON Web Tokens. Anyone who ' +
        'knows this token can freely enter the system if they want, so keep ' +
        'it safe.'
    , type: 'string'
    , default: process.env.SECRET
    , demand: true
    })
    .option('ssid', {
      alias: 'i'
    , describe: 'The name of the session ID cookie.'
    , type: 'string'
    , default: process.env.SSID || 'ssid'
    })
    .epilog('Each option can be be overwritten with an environment variable ' +
      'by converting the option to uppercase, replacing dashes with ' +
      'underscores and prefixing it with `STF_AUTH_SAML2_` (e.g. ' +
      '`STF_AUTH_SAML2_SECRET`). Legacy environment variables like ' +
      'SAML_ID_PROVIDER_ISSUER are still accepted, too, but consider them ' +
      'deprecated.')
}

var handler = function(argv: CommandArgv<typeof builder>) {
  return require('../../units/auth/saml2.js').default({
    port: argv.port
  , secret: argv.secret
  , ssid: argv.ssid
  , appUrl: argv.appUrl
  , saml: {
      entryPoint: argv.samlIdProviderEntryPointUrl
    , issuer: argv.samlIdProviderIssuer
    , certPath: argv.samlIdProviderCertPath
    , callbackUrl: argv.samlIdProviderCallbackUrl
    , wantAssertionsSigned: argv.samlIdProviderWantAssertionsSigned
    , wantAuthnResponseSigned: argv.samlIdProviderWantAuthnResponseSigned
    , audience: argv.samlIdProviderAudience
    , authnContext: argv.samlIdProviderAuthnContext
    , disableRequestedAuthnContext: argv.samlIdProviderDisableRequestedAuthnContext
    }
  })
}

export {command, describe, builder, handler}
