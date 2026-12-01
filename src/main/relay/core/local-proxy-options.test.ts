import { describe, expect, it } from 'vitest'
import {
  DEFAULT_READONLY_NTP,
  localProxyInheritedOptions,
  localProxyNtpOption
} from './local-proxy-options'
import { localProxyGeoControls } from './local-proxy-geo'

describe('local proxy read-only NTP', () => {
  it('defaults to a read-only clock offset so SS2022/VMess survive host clock drift', () => {
    const value = localProxyNtpOption(undefined)
    expect(value).toEqual(DEFAULT_READONLY_NTP)
    expect(value['write-to-system']).toBe(false)
    expect(value).not.toBe(DEFAULT_READONLY_NTP)
    expect(Object.isFrozen(DEFAULT_READONLY_NTP)).toBe(true)
  })

  it('never admits writing the system clock', () => {
    expect(() => localProxyNtpOption({ enable: true, 'write-to-system': true })).toThrow(
      /write-to-system/
    )
    expect(() => localProxyNtpOption({ 'write-to-system': 'yes' })).toThrow(/write-to-system/)
  })

  it('preserves an explicit opt-out and validated overrides', () => {
    expect(localProxyNtpOption({ enable: false, server: 'x' })).toEqual({ enable: false })
    expect(localProxyNtpOption({ server: 'pool.ntp.org', port: 1123, interval: 60 })).toEqual({
      enable: true,
      'write-to-system': false,
      server: 'pool.ntp.org',
      port: 1123,
      interval: 60
    })
  })

  it('rejects unknown or malformed NTP fields', () => {
    expect(() => localProxyNtpOption({ unknown: 1 })).toThrow()
    expect(() => localProxyNtpOption({ port: 0 })).toThrow()
    expect(() => localProxyNtpOption({ interval: 0 })).toThrow()
    expect(() => localProxyNtpOption({ server: ' padded ' })).toThrow()
    expect(() => localProxyNtpOption('on')).toThrow()
  })
})

describe('local proxy geodata loader', () => {
  it('inherits only the two Mihomo loader values', () => {
    expect(localProxyInheritedOptions({ 'geodata-loader': 'standard' })).toEqual({
      'geodata-loader': 'standard'
    })
    expect(() => localProxyInheritedOptions({ 'geodata-loader': 'fast' })).toThrow()
  })

  it('defaults the HTTP runtime to the memory-conservative loader', () => {
    expect(localProxyGeoControls).toMatchObject({ 'geodata-loader': 'memconservative' })
  })
})
