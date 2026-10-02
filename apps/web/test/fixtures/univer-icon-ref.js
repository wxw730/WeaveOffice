import { createElement, createRef, StrictMode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ExpandIcon } from '@univerjs/icons'

// Browser-only fixture, never imported by application code or production builds.
export function verifyIconRefs(host) {
  const root = createRoot(host)
  const objectRef = createRef()
  const callbackRef = { current: null }
  const receiveRef = node => { callbackRef.current = node }
  function render(label) {
    flushSync(() => root.render(createElement(StrictMode, null,
      createElement(ExpandIcon, { key: 'object', ref: objectRef, 'aria-label': label, preserveStrokeWidth: true }),
      createElement(ExpandIcon, { key: 'callback', ref: receiveRef, className: 'callback-icon' }),
      createElement(ExpandIcon, { key: 'plain', className: 'plain-icon' }),
    )))
  }
  render('initial icon')
  const firstSvg = host.querySelector('svg')
  const objectRefMounted = objectRef.current instanceof SVGSVGElement && objectRef.current === firstSvg
  const callbackRefMounted = callbackRef.current instanceof SVGSVGElement && callbackRef.current === host.querySelector('.callback-icon')
  const plainIconRendered = host.querySelector('.plain-icon') instanceof SVGSVGElement
  render('updated icon')
  const refStableAfterUpdate = objectRef.current === firstSvg && objectRef.current?.getAttribute('aria-label') === 'updated icon'
  flushSync(() => root.unmount())
  return {
    objectRefMounted, callbackRefMounted, plainIconRendered, refStableAfterUpdate,
    refsReleased: objectRef.current === null && callbackRef.current === null,
    hostEmptyAfterUnmount: host.childElementCount === 0,
  }
}
