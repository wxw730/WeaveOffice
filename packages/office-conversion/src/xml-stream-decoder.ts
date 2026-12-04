type XmlEncoding = 'utf-8' | 'utf-16le' | 'utf-16be'

function detectXmlEncoding(prefix: Uint8Array): XmlEncoding {
  const [first, second, third, fourth] = prefix
  // Do not mistake UTF-32LE's BOM for UTF-16LE. UTF-32 remains unsupported.
  if (
    first === 0xff && second === 0xfe && third === 0 && fourth === 0 ||
    first === 0 && second === 0 && third === 0xfe && fourth === 0xff
  ) throw new TypeError('Unsupported XML encoding.')

  if (first === 0xff && second === 0xfe) return 'utf-16le'
  if (first === 0xfe && second === 0xff) return 'utf-16be'
  // Also recognize a BOM-less UTF-16 XML declaration (<?xml).
  if (first === 0x3c && second === 0 && third === 0x3f && fourth === 0) return 'utf-16le'
  if (first === 0 && second === 0x3c && third === 0 && fourth === 0x3f) return 'utf-16be'
  return 'utf-8'
}

/** Bounded prefix detection; retain fatal decoding and streaming character checks. */
export function createXmlStreamDecoder() {
  let decoder: TextDecoder | undefined
  let prefix = Buffer.alloc(0)

  return {
    decode(chunk: Uint8Array): string {
      if (decoder) return decoder.decode(chunk, { stream: true })

      const input = prefix.byteLength > 0 ? Buffer.concat([prefix, chunk]) : chunk
      if (input.byteLength < 4) {
        prefix = Buffer.from(input)
        return ''
      }

      decoder = new TextDecoder(detectXmlEncoding(input), { fatal: true })
      prefix = Buffer.alloc(0)
      return decoder.decode(input, { stream: true })
    },

    finish(): string {
      if (!decoder) {
        decoder = new TextDecoder(detectXmlEncoding(prefix), { fatal: true })
        return decoder.decode(prefix)
      }
      return decoder.decode()
    },
  }
}
