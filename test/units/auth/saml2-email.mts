import * as chai from 'chai'
var expect = chai.expect

import {entraEmailClaim, profileEmail} from '../../../lib/units/auth/saml2-email.js'
import yargs from 'yargs'
import {builder} from '../../../lib/cli/auth-saml2/index.js'
import type * as Saml2 from '../../../lib/units/auth/saml2.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

// The real one connects to RethinkDB as it loads, and ends the process if it cannot
mockModule(new URL('../../../lib/db/index.js', import.meta.url), {default: {}})

var {authnContextOptions}: typeof Saml2 =
  await importFresh(new URL('../../../lib/units/auth/saml2.js', import.meta.url))

var emailFormat = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'

describe('auth-saml2 email', function() {
  it('should take the email attribute first, as before', function() {
    expect(profileEmail({
      email: 'user@example.org'
    , [entraEmailClaim]: 'other@example.org'
    , nameID: 'nameid@example.org'
    })).to.deep.equal({email: 'user@example.org', source: 'email'})
  })

  it('should keep an email attribute that does not look like an email', function() {
    expect(profileEmail({email: 'jdoe', nameID: 'jdoe@example.org'}))
      .to.deep.equal({email: 'jdoe', source: 'email'})
  })

  it('should take the first value of a multi-valued attribute', function() {
    expect(profileEmail({email: ['user@example.org', 'alias@example.org']}))
      .to.deep.equal({email: 'user@example.org', source: 'email'})
  })

  it('should skip empty values of a multi-valued attribute', function() {
    // eslint-disable-next-line no-undefined -- how node-saml gives an empty AttributeValue
    expect(profileEmail({email: [undefined, ' ', 'user@example.org']}))
      .to.deep.equal({email: 'user@example.org', source: 'email'})
  })

  it('should pass over an Entra ID email claim that is not an email', function() {
    for (var placeholder of ['N/A', 'none']) {
      expect(profileEmail({
        [entraEmailClaim]: placeholder
      , nameID: 'user@example.org'
      , nameIDFormat: emailFormat
      })).to.deep.equal({email: 'user@example.org', source: 'nameID'})
      expect(profileEmail({[entraEmailClaim]: placeholder})).to.equal(null)
    }
  })

  it('should trim the values it falls back to', function() {
    expect(profileEmail({[entraEmailClaim]: '\n  user@example.org\n'}))
      .to.deep.equal({email: 'user@example.org', source: 'entra'})
    expect(profileEmail({nameID: ' user@example.org ', nameIDFormat: emailFormat}))
      .to.deep.equal({email: 'user@example.org', source: 'nameID'})
  })

  it('should keep the email attribute exactly as before', function() {
    expect(profileEmail({email: ' user@example.org'}))
      .to.deep.equal({email: ' user@example.org', source: 'email'})
  })

  it('should fall back to the Entra ID email claim', function() {
    expect(profileEmail({[entraEmailClaim]: 'user@example.org', nameID: 'upn@example.org'}))
      .to.deep.equal({email: 'user@example.org', source: 'entra'})
  })

  it('should fall back to a NameID in the emailAddress format', function() {
    expect(profileEmail({nameID: 'user@example.org', nameIDFormat: emailFormat}))
      .to.deep.equal({email: 'user@example.org', source: 'nameID'})
  })

  it('should not take a NameID in the emailAddress format that is not an email', function() {
    for (var nameID of ['jdoe', 'a@b', 'two words@example.org']) {
      expect(profileEmail({nameID, nameIDFormat: emailFormat})).to.equal(null)
    }
  })

  it('should not take an email-shaped NameID in any other format', function() {
    expect(profileEmail({nameID: 'user@example.org'})).to.equal(null)
    var formats = [
      'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified'
    , 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent'
    , 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient'
    , 'urn:oasis:names:tc:SAML:2.0:nameid-format:kerberos'
    ]
    for (var nameIDFormat of formats) {
      expect(profileEmail({nameID: 'user@example.org', nameIDFormat})).to.equal(null)
    }
  })

  it('should skip empty values', function() {
    expect(profileEmail({
      email: ''
    , [entraEmailClaim]: []
    , nameID: 'user@example.org'
    , nameIDFormat: emailFormat
    })).to.deep.equal({email: 'user@example.org', source: 'nameID'})
    expect(profileEmail({})).to.equal(null)
  })
})

describe('auth-saml2 authn context', function() {
  var saml = {
    entryPoint: 'https://idp.example.org/sso'
  , issuer: 'stf'
  , certPath: '/dev/null'
  , callbackUrl: 'https://stf.example.org/auth/saml/callback'
  , wantAssertionsSigned: true
  , wantAuthnResponseSigned: true
  }

  it('should leave the node-saml default alone without either option', function() {
    expect(authnContextOptions(saml)).to.deep.equal({})
    expect(authnContextOptions({...saml, authnContext: []})).to.deep.equal({})
  })

  it('should request the configured classes', function() {
    var classes = ['urn:oasis:names:tc:SAML:2.0:ac:classes:Unspecified']
    expect(authnContextOptions({...saml, authnContext: classes}))
      .to.deep.equal({authnContext: classes})
  })

  it('should leave the request out when disabled', function() {
    expect(authnContextOptions({...saml, disableRequestedAuthnContext: true}))
      .to.deep.equal({disableRequestedAuthnContext: true})
  })
})

describe('auth-saml2 CLI', function() {
  var required = [
    '--app-url', 'https://stf.example.org/'
  , '--secret', 'secret'
  , '--saml-id-provider-entry-point-url', 'https://idp.example.org/sso'
  , '--saml-id-provider-issuer', 'stf'
  , '--saml-id-provider-cert-path', '/etc/idp.pem'
  , '--saml-id-provider-callback-url', 'https://stf.example.org/auth/saml/callback'
  ]
  var unspecified = 'urn:oasis:names:tc:SAML:2.0:ac:classes:Unspecified'
  var password = 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport'

  function parse(args: string[]) {
    return builder(yargs([...required, ...args]).exitProcess(false))
      .fail(function(message, error) {
        throw error || new Error(message)
      })
      .parseSync()
  }

  it('should leave both options unset by default', function() {
    var argv = parse([])
    expect(argv).not.to.have.property('samlIdProviderAuthnContext')
    expect(argv).not.to.have.property('samlIdProviderDisableRequestedAuthnContext')
  })

  it('should split a comma-separated list of classes', function() {
    expect(parse(['--saml-id-provider-authn-context', `${unspecified}, ${password}`])
      .samlIdProviderAuthnContext).to.deep.equal([unspecified, password])
  })

  it('should collect a repeated option', function() {
    expect(parse([
      '--saml-id-provider-authn-context', unspecified
    , '--saml-id-provider-authn-context', password
    ]).samlIdProviderAuthnContext).to.deep.equal([unspecified, password])
  })

  it('should refuse classes together with the disabled request', function() {
    expect(() => parse([
      '--saml-id-provider-authn-context', unspecified
    , '--saml-id-provider-disable-requested-authn-context'
    ])).to.throw(/not both/)
  })

  it('should accept classes when the request is explicitly not disabled', function() {
    expect(parse([
      '--saml-id-provider-authn-context', unspecified
    , '--no-saml-id-provider-disable-requested-authn-context'
    ]).samlIdProviderAuthnContext).to.deep.equal([unspecified])
  })
})
